import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  ActivityIndicator,
  Alert,
  Easing,
  Image,
  Modal,
  PanResponder,
  BackHandler,
  Platform,
  Pressable,
  StyleSheet,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getApiErrorMessage } from '../services/authService';
import { captureNativeEvidence } from '../services/nativeEvidenceCapture';
import {
  enqueueEvidence,
  flushEvidenceQueue,
  getQueuedEvidence,
  retryBlockedEvidence,
  type QueuedEvidence,
} from '../services/evidenceUploadQueue';
import { tareasService } from '../services/tareasService';
import { colors, radius, spacing, typography } from '../theme';
import type {
  OperatorTask,
  TaskEvidence,
  TaskEvidenceAsset,
  TaskStatus,
} from '../types/tarea';
import { useTareas } from '../hooks/useTareas';
import { useAuth } from '../store/AuthProvider';
import { AppButton } from './AppButton';
import { EvidenceGallery } from './EvidenceGallery';
import { DesktopTasksTable, type TaskStatusFilter } from './DesktopTasksTable';
import { EvidenceCamera } from './EvidenceCamera';
import { isWithinEvidenceUploadLimit } from '../utils/evidenceUploadLimits';

type TasksSectionProps = {
  operatorCode: string | null;
  initialStatusFilter?: TaskStatusFilter;
};

const MAX_PHOTOS_PER_TASK = 12;
const TASK_PAGE_SIZE = 8;
const MAX_VIDEOS_PER_TASK = 2;
const MAX_SELECTED_FILES = MAX_PHOTOS_PER_TASK + MAX_VIDEOS_PER_TASK;
const MAX_VIDEO_DURATION_MS = 3 * 60 * 1000;
const SUPPORTED_EVIDENCE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'video/mp4',
  'video/quicktime',
]);

export function TasksSection({ operatorCode, initialStatusFilter = 'TODAS' }: TasksSectionProps) {
  const { width } = useWindowDimensions();
  const desktop = Platform.OS === 'web' && width >= 1200;
  const queryClient = useQueryClient();
  const { operator } = useAuth();
  const canManageEvidence = operator?.rolId === 1 || operator?.rolId === 2;
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null);
  const [preparingEvidence, setPreparingEvidence] = useState<'photo' | 'video' | null>(null);
  const [taskPageState, setTaskPageState] = useState({ filterKey: '', page: 1 });
  const [statusFilter, setStatusFilter] = useState<TaskStatusFilter>(initialStatusFilter);
  const detailBackSwipe = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) =>
          selectedTaskId !== null && preparingEvidence === null &&
          gesture.x0 <= 64 &&
          gesture.dx >= 36 &&
          Math.abs(gesture.dy) < 55,
        onPanResponderRelease: (_event, gesture) => {
          if (selectedTaskId === null || preparingEvidence !== null || gesture.dx < 92) return;
          setSelectedTaskId(null);
          setSelectedAssets([]);
          setActionError(null);
          setActionSuccess(null);
        },
      }),
    [selectedTaskId, preparingEvidence],
  );
  const [selectedAssets, setSelectedAssets] = useState<TaskEvidenceAsset[]>([]);
  const selectedAssetsRef = useRef<TaskEvidenceAsset[]>([]);
  useEffect(() => { selectedAssetsRef.current = selectedAssets; }, [selectedAssets]);
  useEffect(() => () => selectedAssetsRef.current.forEach(releaseWebAsset), []);
  const [isSourcePickerVisible, setIsSourcePickerVisible] = useState(false);
  const [cameraMode, setCameraMode] = useState<'photo' | 'video' | null>(null);
  const [isCompletionConfirmVisible, setIsCompletionConfirmVisible] = useState(false);
  const [completionWarning, setCompletionWarning] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [completedTask, setCompletedTask] = useState<OperatorTask | null>(null);
  const pendingPickerAction = useRef<(() => Promise<void>) | null>(null);
  const pickerInProgress = useRef(false);
  const tasksQuery = useTareas(Boolean(operatorCode));
  const taskList = useMemo(() => tasksQuery.data ?? [], [tasksQuery.data]);
  const taskFilters: { id: TaskStatusFilter; label: string; color: string; background: string }[] = [
    { id: 'TODAS', label: 'Todos', color: '#536273', background: '#536273' },
    { id: 'PENDIENTE', label: 'Pendientes', color: '#B86A00', background: '#C77700' },
    { id: 'EN_PROCESO', label: 'En Proceso', color: '#1769AA', background: '#1769AA' },
    { id: 'COMPLETADA', label: 'Completadas', color: '#20845A', background: '#20845A' },
    { id: 'CERRADO', label: 'Cerradas', color: '#52606D', background: '#52606D' },
  ];
  const taskCounts = useMemo(() => taskList.reduce<Record<TaskStatusFilter, number>>((counts, task) => {
    counts.TODAS += 1;
    const state = task.estado.trim().toUpperCase();
    if (state === 'PENDIENTE') counts.PENDIENTE += 1;
    else if (state === 'EN_PROCESO') counts.EN_PROCESO += 1;
    else if (state === 'COMPLETADA') counts.COMPLETADA += 1;
    else if (state === 'CERRADO' || state === 'CERRADA') counts.CERRADO += 1;
    return counts;
  }, { TODAS: 0, PENDIENTE: 0, EN_PROCESO: 0, COMPLETADA: 0, CERRADO: 0 }), [taskList]);
  const filteredTaskList = useMemo(() => statusFilter === 'TODAS'
    ? taskList
    : taskList.filter((task) => task.estado.trim().toUpperCase() === statusFilter
      || (statusFilter === 'CERRADO' && task.estado.trim().toUpperCase() === 'CERRADA')),
  [statusFilter, taskList]);
  const taskPageCount = Math.max(1, Math.ceil(filteredTaskList.length / TASK_PAGE_SIZE));
  const pageFilterKey = `${operatorCode ?? ''}:${statusFilter}`;
  const currentTaskPage = Math.min(taskPageState.filterKey === pageFilterKey ? taskPageState.page : 1, taskPageCount);
  const visibleTasks = filteredTaskList.slice((currentTaskPage - 1) * TASK_PAGE_SIZE, currentTaskPage * TASK_PAGE_SIZE);
  const changeTaskPage = (nextPage: number) => setTaskPageState({ filterKey: pageFilterKey, page: nextPage });
  const detailQuery = useQuery({
    queryKey: ['tarea', selectedTaskId],
    queryFn: () => tareasService.getById(selectedTaskId!),
    enabled: selectedTaskId !== null,
    staleTime: 0,
  });
  const queuedEvidenceQuery = useQuery({
    queryKey: ['evidence-upload-queue', selectedTaskId],
    queryFn: () => getQueuedEvidence(selectedTaskId ?? undefined),
    enabled: selectedTaskId !== null && Platform.OS !== 'web',
    refetchInterval: 2_000,
  });
  const selectedOwnerIdentification = operator?.identificacion ?? '';

  const uploadMutation = useMutation({
    mutationFn: async () => {
      if (selectedTaskId === null) {
        throw new Error('Selecciona una tarea antes de subir evidencias.');
      }
      if (Platform.OS === 'web') {
        return {
          kind: 'web' as const,
          result: await tareasService.uploadEvidence(selectedTaskId, selectedAssets),
        };
      }
      if (!selectedOwnerIdentification) {
        throw new Error('No se pudo identificar al operador para guardar la evidencia en cola.');
      }
      await enqueueEvidence(selectedTaskId, selectedOwnerIdentification, selectedAssets);
      let uploadedTaskIds: number[] = [];
      try {
        uploadedTaskIds = await flushEvidenceQueue(selectedOwnerIdentification);
      } catch (error) {
        // The files and capture metadata are already durable; network-state
        // detection must never make the user re-enqueue the same evidence.
        console.warn('La evidencia quedó en cola; no se pudo iniciar la sincronización:', error);
      }
      return { kind: 'native' as const, uploaded: uploadedTaskIds.includes(selectedTaskId) };
    },
    onSuccess: async (result) => {
      if (result.kind === 'web') {
        const { tarea, evidencias_agregadas } = result.result;
        queryClient.setQueryData(['tarea', tarea.id], tarea);
        await queryClient.invalidateQueries({ queryKey: ['tareas'] });
        const uploadedEvidence = tarea.evidencias.slice(-evidencias_agregadas);
        const missingLocation = uploadedEvidence.length !== evidencias_agregadas
          || uploadedEvidence.some((evidence) => !evidence.ubicacion);
        setActionError(missingLocation
          ? 'La API confirmó la carga, pero no devolvió la ubicación de las evidencias. No las vuelvas a subir; verifica que la web esté conectada al backend actualizado.'
          : null);
        setActionSuccess(missingLocation
          ? null
          : `${evidencias_agregadas} evidencia${evidencias_agregadas === 1 ? '' : 's'} subida${evidencias_agregadas === 1 ? '' : 's'}. La tarea está en proceso.`);
      } else {
        await queryClient.invalidateQueries({ queryKey: ['evidence-upload-queue', selectedTaskId] });
        await queryClient.invalidateQueries({ queryKey: ['tarea', selectedTaskId] });
        await queryClient.invalidateQueries({ queryKey: ['tareas'] });
        selectedAssets.forEach(releaseWebAsset);
        setSelectedAssets([]);
        let stillQueued: QueuedEvidence[] = [];
        try {
          stillQueued = await getQueuedEvidence(selectedTaskId ?? undefined);
        } catch (error) {
          console.warn('No se pudo consultar el estado local de la cola:', error);
          setActionError(null);
          setActionSuccess('La evidencia quedó guardada en este dispositivo. Se intentará subir cuando haya conexión.');
          return;
        }
        setActionError(stillQueued.find((item) => item.blockedMessage)?.blockedMessage ?? null);
        setActionSuccess(stillQueued.length
          ? `${stillQueued.length} evidencia${stillQueued.length === 1 ? '' : 's'} guardada${stillQueued.length === 1 ? '' : 's'} en cola. Se subirán automáticamente cuando haya conexión.`
          : 'Evidencias subidas correctamente. La tarea está en proceso.');
      }
      if (result.kind === 'web') {
        selectedAssets.forEach(releaseWebAsset);
        setSelectedAssets([]);
      }
    },
    onError: (error: unknown) => {
      setActionError(
        getApiErrorMessage(error, 'No fue posible subir las evidencias. Inténtalo nuevamente.'),
      );
    },
  });

  const statusMutation = useMutation({
    mutationFn: (estado: TaskStatus) => {
      if (selectedTaskId === null) {
        throw new Error('Selecciona una tarea antes de actualizar su estado.');
      }
      return tareasService.updateStatus(selectedTaskId, estado);
    },
    onSuccess: async (task) => {
      queryClient.setQueryData(['tarea', task.id], task);
      await queryClient.invalidateQueries({ queryKey: ['tareas'] });
      setActionError(null);
      setActionSuccess(null);
      if (task.estado === 'COMPLETADA') setCompletedTask(task);
    },
    onError: (error: unknown) => {
      setActionError(
        getApiErrorMessage(error, 'No fue posible actualizar el estado de la tarea.'),
      );
    },
  });

  const deleteEvidenceMutation = useMutation({
    mutationFn: ({ taskId, nombre }: { taskId: number; nombre: string }) =>
      tareasService.deleteEvidence(taskId, nombre),
    onSuccess: async (task) => {
      queryClient.setQueryData(['tarea', task.id], task);
      await queryClient.invalidateQueries({ queryKey: ['tareas'] });
    },
  });

  const addAssets = (assets: TaskEvidenceAsset[]): boolean => {
    setActionError(null);
    setActionSuccess(null);
    if (assets.some((asset) => !SUPPORTED_EVIDENCE_TYPES.has(asset.mimeType))) {
      Alert.alert(
        'Formato no compatible',
        'El servidor admite imágenes JPG, PNG, WEBP, HEIC o HEIF y videos MP4 o MOV.',
      );
      return false;
    }
    const additions = assets
      .filter((asset) => !selectedAssets.some((selected) => selected.uri === asset.uri));
    const existingEvidence = detailQuery.data?.evidencias ?? [];
    const photoCount = existingEvidence.filter((item) => item.tipo === 'image').length
      + selectedAssets.filter((item) => item.mimeType.startsWith('image/')).length;
    const videoCount = existingEvidence.filter((item) => item.tipo === 'video').length
      + selectedAssets.filter((item) => item.mimeType.startsWith('video/')).length;
    const addedPhotos = additions.filter((item) => item.mimeType.startsWith('image/')).length;
    const addedVideos = additions.filter((item) => item.mimeType.startsWith('video/')).length;
    if (photoCount + addedPhotos > MAX_PHOTOS_PER_TASK) {
      Alert.alert('Límite de fotografías', 'Solo se permiten máximo 12 fotografías por tarea.');
      return false;
    }
    if (videoCount + addedVideos > MAX_VIDEOS_PER_TASK) {
      Alert.alert('Límite de videos', 'Solo se permiten máximo 2 videos por tarea.');
      return false;
    }
    if (selectedAssets.length + additions.length > MAX_SELECTED_FILES) {
      Alert.alert(
        'Límite de archivos',
        `Puedes adjuntar hasta ${MAX_SELECTED_FILES} archivos por envío.`,
      );
      return false;
    }
    const videosOverLimit = additions.filter(
      (asset) =>
        asset.mimeType.startsWith('video/')
        && typeof asset.durationMs === 'number'
        && asset.durationMs > MAX_VIDEO_DURATION_MS,
    );
    if (videosOverLimit.length > 0) {
      Alert.alert(
        'Video demasiado largo',
        'Solo se permiten videos de hasta 3 minutos. Graba o selecciona un video más corto.',
      );
      return false;
    }
    if (!isWithinEvidenceUploadLimit([...selectedAssets, ...additions])) {
      Alert.alert('Archivos muy pesados', 'El tamaño total no puede superar 1536 MB por envío.');
      return false;
    }
    setSelectedAssets([...selectedAssets, ...additions]);
    return true;
  };

  const runPendingPickerAction = async () => {
    const action = pendingPickerAction.current;
    if (!action) return;
    pendingPickerAction.current = null;
    try {
      await action();
    } finally {
      pickerInProgress.current = false;
    }
  };

  const launchPickerAfterDismiss = (action: () => Promise<void>) => {
    if (pickerInProgress.current) return;
    pickerInProgress.current = true;
    pendingPickerAction.current = action;
    setIsSourcePickerVisible(false);
    if (Platform.OS === 'web') {
      void runPendingPickerAction();
      return;
    }
    setTimeout(() => void runPendingPickerAction(), 500);
  };

  const captureNative = async (mode: 'photo' | 'video') => {
    try {
      const asset = await captureNativeEvidence(
        mode, MAX_VIDEO_DURATION_MS / 1000, setPreparingEvidence,
      );
      if (asset) addAssets([asset]);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : (
        mode === 'photo' ? 'No fue posible tomar la foto.' : 'No fue posible grabar el video.'
      ));
    } finally {
      setPreparingEvidence(null);
    }
  };

  const removeAsset = (uri: string) => {
    const removed = selectedAssets.find((asset) => asset.uri === uri);
    if (removed) releaseWebAsset(removed);
    setSelectedAssets((assets) => assets.filter((asset) => asset.uri !== uri));
  };

  useEffect(() => {
    if (selectedTaskId === null) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (preparingEvidence !== null) return true;
      setSelectedTaskId(null);
      setSelectedAssets([]);
      setActionError(null);
      setActionSuccess(null);
      return true;
    });
    return () => subscription.remove();
  }, [selectedTaskId, preparingEvidence]);

  if (!operatorCode) {
    return (
      <View style={styles.noticeCard}>
        <Text style={styles.noticeTitle}>Tareas no disponibles</Text>
        <Text style={styles.bodyText}>
          {operator?.rolId === 3
            ? 'Tu cuenta de operador está habilitada. Las tareas se mostrarán cuando Kactus genere tu código de operador.'
            : 'Esta función está disponible para perfiles con código de operador.'}
        </Text>
      </View>
    );
  }

  if (selectedTaskId !== null) {
    const task = detailQuery.data;
    return (
      <View style={styles.section} {...detailBackSwipe.panHandlers}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: preparingEvidence !== null }}
          disabled={preparingEvidence !== null}
          onPress={() => {
            setSelectedTaskId(null);
            setSelectedAssets([]);
            setActionError(null);
            setActionSuccess(null);
          }}
          style={styles.backButton}
        >
          <Text style={styles.backButtonText}>‹  Volver a tareas</Text>
        </Pressable>
        {detailQuery.isLoading ? (
          <ActivityIndicator color={colors.primary} style={styles.loader} />
        ) : detailQuery.isError || !task ? (
          <View style={styles.noticeCard}>
            <Text style={styles.bodyText}>No fue posible cargar el detalle de la tarea.</Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => void detailQuery.refetch()}
            >
              <Text style={styles.retryText}>Reintentar</Text>
            </Pressable>
          </View>
        ) : (
          <TaskDetail
            task={task}
            operatorCode={operatorCode}
            selectedAssets={selectedAssets}
            queuedEvidence={queuedEvidenceQuery.data ?? []}
            preparingEvidence={preparingEvidence}
            isUploading={uploadMutation.isPending}
            isUpdatingStatus={statusMutation.isPending}
            actionError={actionError}
            actionSuccess={actionSuccess}
            canManageEvidence={canManageEvidence}
            onDeleteEvidence={(evidence) => deleteEvidenceMutation.mutateAsync({ taskId: task.id, nombre: evidence.nombre })}
            onAttach={() => setIsSourcePickerVisible(true)}
            onRemoveAsset={removeAsset}
            onUpload={() => uploadMutation.mutate()}
            onRetryQueued={async () => {
              if (selectedTaskId === null || !selectedOwnerIdentification) return;
              setActionError(null);
              await retryBlockedEvidence(selectedTaskId);
              const uploadedTaskIds = await flushEvidenceQueue(selectedOwnerIdentification);
              await queryClient.invalidateQueries({ queryKey: ['evidence-upload-queue', selectedTaskId] });
              if (uploadedTaskIds.includes(selectedTaskId)) {
                await queryClient.invalidateQueries({ queryKey: ['tarea', selectedTaskId] });
                await queryClient.invalidateQueries({ queryKey: ['tareas'] });
              }
              const remaining = await getQueuedEvidence(selectedTaskId);
              setActionError(remaining.find((item) => item.blockedMessage)?.blockedMessage ?? null);
              setActionSuccess(remaining.length
                ? 'La evidencia sigue guardada en este dispositivo y se reintentará al recuperar conexión.'
                : 'Evidencias pendientes subidas correctamente.');
            }}
            onComplete={() => {
              if ((queuedEvidenceQuery.data?.length ?? 0) > 0) {
                setCompletionWarning('Hay evidencias pendientes de subir. Espera a que se complete la sincronización antes de marcar la tarea como completada.');
                return;
              }
              const photos = task.evidencias.filter((item) => item.tipo === 'image').length;
              const videos = task.evidencias.filter((item) => item.tipo === 'video').length;
              if (photos < MAX_PHOTOS_PER_TASK || videos < MAX_VIDEOS_PER_TASK) {
                setCompletionWarning(
                  `No se puede completar la tarea #${task.id} debido a que no cumple con la cantidad de evidencias. Fotos ${photos}/${MAX_PHOTOS_PER_TASK} - Videos ${videos}/${MAX_VIDEOS_PER_TASK}.`,
                );
              } else {
                setIsCompletionConfirmVisible(true);
              }
            }}
          />
        )}
        <MediaSourcePicker
          visible={isSourcePickerVisible}
          onDismiss={() => void runPendingPickerAction()}
          onClose={() => setIsSourcePickerVisible(false)}
          onTakePhoto={() => launchPickerAfterDismiss(
            Platform.OS === 'web' ? async () => setCameraMode('photo') : () => captureNative('photo'),
          )}
          onRecordVideo={() => launchPickerAfterDismiss(
            Platform.OS === 'web' ? async () => setCameraMode('video') : () => captureNative('video'),
          )}
        />
        {cameraMode && (
          <EvidenceCamera
            mode={cameraMode}
            onClose={() => setCameraMode(null)}
            onCapture={(asset) => {
              if (!addAssets([asset])) releaseWebAsset(asset);
              setCameraMode(null);
            }}
          />
        )}
        <TaskCompletionConfirmModal
          visible={isCompletionConfirmVisible}
          onCancel={() => setIsCompletionConfirmVisible(false)}
          onConfirm={() => {
            setIsCompletionConfirmVisible(false);
            statusMutation.mutate('COMPLETADA');
          }}
        />
        <Modal transparent animationType="fade" visible={completionWarning !== null} onRequestClose={() => setCompletionWarning(null)}>
          <View style={styles.completionBackdrop}>
            <View style={styles.confirmationCard} accessibilityRole="alert">
              <Text style={{ color: '#b45309', fontSize: 28 }}>⚠</Text>
              <Text style={styles.confirmationTitle}>Evidencias incompletas</Text>
              <Text style={styles.confirmationMessage}>{completionWarning}</Text>
              <Pressable accessibilityRole="button" onPress={() => setCompletionWarning(null)} style={[styles.confirmationPrimaryButton, { backgroundColor: '#c76a00' }]}>
                <Text style={styles.confirmationPrimaryButtonText}>Entendido</Text>
              </Pressable>
            </View>
          </View>
        </Modal>
        <TaskCompletionModal
          visible={completedTask !== null}
          onClose={() => setCompletedTask(null)}
        />
      </View>
    );
  }

  return (
    <View style={styles.section}>
      {!desktop ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.taskFilterBar}>
          {taskFilters.map((filter) => {
            const selected = statusFilter === filter.id;
            return (
              <Pressable
                key={filter.id}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => setStatusFilter(filter.id)}
                style={[
                  styles.taskFilterChip,
                  { borderColor: filter.color, backgroundColor: selected ? filter.background : '#FFFFFF' },
                  selected && styles.taskFilterChipSelected,
                ]}
              >
                <Text style={[styles.taskFilterText, { color: selected ? '#FFFFFF' : filter.color }]}>
                  {filter.label} ({taskCounts[filter.id]})
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
      {tasksQuery.isLoading ? (
        <ActivityIndicator color={colors.primary} style={styles.loader} />
      ) : tasksQuery.isError ? (
        <View style={styles.noticeCard}>
          <Text style={styles.bodyText}>No fue posible cargar tus tareas.</Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => void tasksQuery.refetch()}
          >
            <Text style={styles.retryText}>Reintentar</Text>
          </Pressable>
        </View>
      ) : tasksQuery.data?.length ? (
        desktop ? (
          <DesktopTasksTable
            tasks={tasksQuery.data}
            initialStatus={initialStatusFilter}
            onOpen={(task) => {
              setActionError(null);
              setActionSuccess(null);
              setSelectedAssets([]);
              setSelectedTaskId(task.id);
            }}
          />
        ) : <View style={styles.taskList}>
          {filteredTaskList.length ? visibleTasks.map((task) => (
            <TaskCard
              key={task.id}
              task={task}
              onPress={() => {
                setActionError(null);
                setActionSuccess(null);
                setSelectedAssets([]);
                setSelectedTaskId(task.id);
              }}
            />
          )) : <View style={styles.noticeCard}><Text style={styles.noticeTitle}>No hay tareas en este estado</Text><Text style={styles.bodyText}>Prueba con otro filtro para ver más tareas.</Text></View>}
          {filteredTaskList.length ? <View style={styles.taskPagination}><Text style={styles.taskPaginationLabel}>{(currentTaskPage - 1) * TASK_PAGE_SIZE + 1}–{Math.min(currentTaskPage * TASK_PAGE_SIZE, filteredTaskList.length)} de {filteredTaskList.length}</Text><View style={styles.taskPaginationActions}><Pressable accessibilityRole="button" disabled={currentTaskPage <= 1} onPress={() => changeTaskPage(currentTaskPage - 1)} style={[styles.taskPageButton, currentTaskPage <= 1 && styles.taskPageButtonDisabled]}><Text style={styles.taskPageButtonText}>‹</Text></Pressable><Text style={styles.taskPaginationLabel}>{currentTaskPage} / {taskPageCount}</Text><Pressable accessibilityRole="button" disabled={currentTaskPage >= taskPageCount} onPress={() => changeTaskPage(currentTaskPage + 1)} style={[styles.taskPageButton, currentTaskPage >= taskPageCount && styles.taskPageButtonDisabled]}><Text style={styles.taskPageButtonText}>›</Text></Pressable></View></View> : null}
        </View>
      ) : (
        <View style={styles.emptyCard}>
          <View style={styles.emptyIcon}>
            <Text style={styles.emptyIconText}>✓</Text>
          </View>
          <Text style={styles.noticeTitle}>No tienes tareas pendientes</Text>
          <Text style={styles.bodyText}>
            Cuando te asignen una tarea, aparecerá aquí.
          </Text>
        </View>
      )}
    </View>
  );
}

function TaskCard({
  task,
  onPress,
}: {
  task: OperatorTask;
  onPress: () => void;
}) {
  const status = getStatusPresentation(task.estado);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.taskCard, pressed && styles.taskCardPressed]}
    >
      <View style={styles.taskCardHeader}>
        <Text numberOfLines={2} style={styles.taskCardTitle}>
          Tarea #{task.id} · {task.tipo_tarea}
        </Text>
        <TaskStatusBadge status={task.estado} />
      </View>
      <Text numberOfLines={2} style={styles.bodyText}>
        {task.descripcion}
      </Text>
      <View style={styles.taskCardFooter}>
        <Text style={styles.taskCardDate}>{formatDate(task.fecha_creacion)}</Text>
        <Text style={styles.taskCardEvidence}>
          {task.evidencias.length} evidencia{task.evidencias.length === 1 ? '' : 's'}
        </Text>
        <Text style={[styles.taskCardArrow, { color: status.color }]}>›</Text>
      </View>
    </Pressable>
  );
}

function noveltyCategoryLabel(category: 'ico' | 'inasistencias' | 'danos' | 'isv'): string {
  if (category === 'ico') return 'ICO';
  if (category === 'danos') return 'Daño Operativo';
  if (category === 'isv') return 'ISV';
  return 'Inasistencia';
}

function TaskDetail({
  task,
  operatorCode,
  selectedAssets,
  queuedEvidence,
  preparingEvidence,
  isUploading,
  isUpdatingStatus,
  actionError,
  actionSuccess,
  canManageEvidence,
  onDeleteEvidence,
  onAttach,
  onRemoveAsset,
  onUpload,
  onRetryQueued,
  onComplete,
}: {
  task: OperatorTask;
  operatorCode: string;
  selectedAssets: TaskEvidenceAsset[];
  queuedEvidence: QueuedEvidence[];
  preparingEvidence: 'photo' | 'video' | null;
  isUploading: boolean;
  isUpdatingStatus: boolean;
  actionError: string | null;
  actionSuccess: string | null;
  canManageEvidence: boolean;
  onDeleteEvidence: (evidence: TaskEvidence) => Promise<unknown>;
  onAttach: () => void;
  onRemoveAsset: (uri: string) => void;
  onUpload: () => void;
  onRetryQueued: () => void;
  onComplete: () => void;
}) {
  const canAttach =
    task.estado !== 'COMPLETADA' && task.estado !== 'CERRADO';
  const status = getStatusPresentation(task.estado);

  return (
    <View style={styles.section}>
      <View style={styles.detailHero}>
        <View style={styles.detailHeroTop}>
          <Text style={styles.detailEyebrow}>TAREA #{task.id}</Text>
          <TaskStatusBadge status={task.estado} />
        </View>
        <Text style={styles.detailTitle}>{task.tipo_tarea}</Text>
        <Text style={styles.detailDate}>Asignada el {formatDate(task.fecha_creacion)}</Text>
        <View style={[styles.progressTrack, { backgroundColor: status.trackColor }]}>
          <View style={[styles.progressFill, { backgroundColor: status.color }]} />
        </View>
      </View>

      <View style={styles.detailCard}>
        <Text style={styles.cardLabel}>DESCRIPCIÓN</Text>
        <Text style={styles.detailDescription}>{task.descripcion}</Text>
      </View>

      {task.novedades_ids.length > 0 ? (
        <View style={styles.detailCard}>
          <Text style={styles.cardLabel}>NOVEDADES RELACIONADAS</Text>
          <View style={styles.relatedNoveltyList}>
            {(task.novedades_referencias?.length
              ? task.novedades_referencias.map((item) => ({
                  key: `${item.categoria}:${item.id_novedad}`,
                  label: `${noveltyCategoryLabel(item.categoria)} #${item.id_novedad}`,
                }))
              : task.novedades_ids.map((id) => ({ key: String(id), label: `Novedad #${id}` }))
            ).map((novelty) => (
              <View key={novelty.key} style={styles.relatedNovelty}>
                <Text style={styles.relatedNoveltyText}>{novelty.label}</Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}

      <View style={styles.evidenceSection}>
        <View style={styles.evidenceSectionHeader}>
          <View>
            <Text style={styles.cardTitle}>Evidencias</Text>
            <Text style={styles.evidenceHint}>
              {task.evidencias.length} archivo{task.evidencias.length === 1 ? '' : 's'} enviado{task.evidencias.length === 1 ? '' : 's'}
            </Text>
          </View>
          {canAttach ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: preparingEvidence !== null || isUploading }}
              disabled={preparingEvidence !== null || isUploading}
              onPress={onAttach}
              style={styles.attachSmallButton}
            >
              <Text style={styles.attachSmallButtonText}>＋ Adjuntar</Text>
            </Pressable>
          ) : null}
        </View>

        {preparingEvidence ? (
          <View
            accessibilityRole="progressbar"
            accessibilityLabel={preparingEvidence === 'photo' ? 'Preparando imágenes' : 'Preparando video'}
            style={styles.preparingVideo}
          >
            <ActivityIndicator color={colors.primary} />
            <Text style={styles.preparingVideoText}>
              {preparingEvidence === 'photo' ? 'Preparando imágenes...' : 'Preparando video...'}
            </Text>
          </View>
        ) : null}

        <EvidenceGallery
          canDeleteEvidence={!['CERRADO', 'CERRADA'].includes(task.estado.toUpperCase())}
          emptyMessage="Aún no has enviado evidencias para esta tarea."
          evidences={task.evidencias}
          onDeleteEvidence={onDeleteEvidence}
          taskId={task.id}
        />

        {queuedEvidence.length > 0 ? (
          <View style={styles.selectedEvidence}>
            <Text style={styles.cardLabel}>PENDIENTES DE SINCRONIZAR ({queuedEvidence.length})</Text>
            <Text style={styles.evidenceHint}>
              Están guardadas en este dispositivo con su fecha y ubicación de captura. Se subirán al recuperar conexión.
            </Text>
            {queuedEvidence.map((item) => (
              <View key={item.uploadId} style={styles.queuedEvidenceRow}>
                <Text numberOfLines={1} style={styles.queuedEvidenceName}>{item.name}</Text>
                <Text style={styles.queuedEvidenceStatus}>
                  {item.blockedMessage ? 'Requiere revisión' : 'En cola'}
                </Text>
                {item.blockedMessage ? (
                  <Text accessibilityRole="alert" style={styles.actionError}>{item.blockedMessage}</Text>
                ) : null}
              </View>
            ))}
            {queuedEvidence.some((item) => item.blockedMessage) ? (
              <AppButton onPress={onRetryQueued} title="Reintentar evidencias" />
            ) : null}
          </View>
        ) : null}

        {selectedAssets.length ? (
          <View style={styles.selectedEvidence}>
            <Text style={styles.cardLabel}>LISTAS PARA SUBIR</Text>
            <Text style={styles.evidenceHint}>
              Vista previa de los datos de captura. La marca se incorpora al archivo al subirlo.
            </Text>
            <View style={styles.previewGrid}>
              {selectedAssets.map((asset) => (
                <View key={asset.uri} style={styles.previewCard}>
                  <View>
                    {asset.mimeType.startsWith('image/') ? (
                      <Image source={{ uri: asset.uri }} resizeMode="contain" style={styles.previewImage} />
                    ) : (
                      <View style={styles.videoPreview}>
                        <Text style={styles.videoPreviewIcon}>▶</Text>
                        <Text numberOfLines={1} style={styles.videoPreviewLabel}>
                          VIDEO
                        </Text>
                      </View>
                    )}
                    <View pointerEvents="none" style={styles.watermarkPreview}>
                      <Text style={styles.watermarkPreviewText}>{operatorCode}</Text>
                      <Text style={styles.watermarkPreviewText}>
                        {formatCaptureDate(asset.capturedAt)}
                      </Text>
                      <Text style={styles.watermarkPreviewText}>
                        {asset.latitude.toFixed(5)}, {asset.longitude.toFixed(5)}
                      </Text>
                    </View>
                  </View>
                  <Pressable
                    accessibilityLabel={`Eliminar ${asset.name}`}
                    accessibilityRole="button"
                    disabled={preparingEvidence !== null || isUploading}
                    onPress={() => onRemoveAsset(asset.uri)}
                    style={styles.removeEvidenceButton}
                  >
                    <Text style={styles.removeEvidenceText}>×</Text>
                  </Pressable>
                  <Text numberOfLines={1} style={styles.previewName}>
                    {asset.name}
                  </Text>
                </View>
              ))}
            </View>
            <AppButton
              disabled={isUploading || preparingEvidence !== null}
              loading={isUploading}
              onPress={onUpload}
              title="Subir evidencias"
            />
          </View>
        ) : null}
      </View>

      {actionError ? (
        <Text accessibilityRole="alert" style={styles.actionError}>
          {actionError}
        </Text>
      ) : null}
      {actionSuccess ? (
        <Text accessibilityRole="alert" style={styles.actionSuccess}>
          {actionSuccess}
        </Text>
      ) : null}

      {(task.estado === 'EN_PROCESO' || task.estado === 'PENDIENTE') ? (
        <AppButton
          disabled={isUpdatingStatus || preparingEvidence !== null}
          loading={isUpdatingStatus}
          onPress={onComplete}
          title="Marcar como completada"
        />
      ) : null}
    </View>
  );
}

function TaskStatusBadge({ status }: { status: TaskStatus }) {
  const presentation = getStatusPresentation(status);
  return (
    <View style={[styles.statusBadge, { backgroundColor: presentation.trackColor }]}>
      <View style={[styles.statusDot, { backgroundColor: presentation.color }]} />
      <Text style={[styles.statusBadgeText, { color: presentation.color }]}>
        {presentation.label}
      </Text>
    </View>
  );
}

function TaskCompletionModal({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const [scale] = useState(() => new Animated.Value(1));

  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(scale, {
          toValue: 1.18,
          duration: 450,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(scale, {
          toValue: 1,
          duration: 450,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    );
    if (visible) animation.start();
    return () => animation.stop();
  }, [scale, visible]);

  return (
    <Modal
      animationType="fade"
      onRequestClose={onClose}
      transparent
      visible={visible}
    >
      <View style={styles.completionBackdrop}>
        <View style={styles.completionCard}>
          <Animated.View
            accessibilityLabel="Icono animado de felicitaciones"
            style={[
              styles.completionIcon,
              { transform: [{ scale }] },
            ]}
          >
            <Text style={styles.completionEmoji}>🎉</Text>
          </Animated.View>
          <Text style={styles.completionTitle}>¡Tarea completada!</Text>
          <Text style={styles.completionMessage}>
            Felicidades, has completado la tarea. El área de Operaciones
            validará las evidencias y gestionará las novedades relacionadas.
          </Text>
          <AppButton onPress={onClose} title="Entendido" />
        </View>
      </View>
    </Modal>
  );
}

function TaskCompletionConfirmModal({
  visible,
  onCancel,
  onConfirm,
}: {
  visible: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal
      animationType="fade"
      onRequestClose={onCancel}
      transparent
      visible={visible}
    >
      <View style={styles.completionBackdrop}>
        <View style={styles.confirmationCard}>
          <Text style={styles.confirmationTitle}>Completar tarea</Text>
          <Text style={styles.confirmationMessage}>
            ¿Confirmas que la tarea está lista para ser completada?
          </Text>
          <View style={styles.confirmationActions}>
            <Pressable
              accessibilityRole="button"
              onPress={onCancel}
              style={styles.confirmationSecondaryButton}
            >
              <Text style={styles.confirmationSecondaryButtonText}>Cancelar</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={onConfirm}
              style={styles.confirmationPrimaryButton}
            >
              <Text style={styles.confirmationPrimaryButtonText}>Completar</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function MediaSourcePicker({
  visible,
  onDismiss,
  onClose,
  onTakePhoto,
  onRecordVideo,
}: {
  visible: boolean;
  onDismiss: () => void;
  onClose: () => void;
  onTakePhoto: () => void;
  onRecordVideo: () => void;
}) {
  return (
    <Modal
      animationType="slide"
      onDismiss={onDismiss}
      onRequestClose={onClose}
      transparent
      visible={visible}
    >
      <View style={styles.pickerBackdrop}>
        <Pressable
          accessibilityLabel="Cerrar selección de evidencia"
          accessibilityRole="button"
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        />
        <View style={styles.pickerSheet}>
          <View style={styles.pickerHandle} />
          <Text style={styles.cardTitle}>Adjuntar evidencia</Text>
          <Text style={styles.bodyText}>Las evidencias deben tomarse con la cámara y requieren ubicación.</Text>
          <MediaSourceButton icon="◉" label="Tomar Foto" onPress={onTakePhoto} />
          <MediaSourceButton icon="▶" label="Grabar Video" onPress={onRecordVideo} />
          <Pressable accessibilityRole="button" onPress={onClose} style={styles.cancelButton}>
            <Text style={styles.cancelButtonText}>Cancelar</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

function MediaSourceButton({
  icon,
  label,
  onPress,
}: {
  icon: string;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={styles.sourceButton}>
      <View style={styles.sourceIcon}>
        <Text style={styles.sourceIconText}>{icon}</Text>
      </View>
      <Text style={styles.sourceButtonText}>{label}</Text>
      <Text style={styles.sourceArrow}>›</Text>
    </Pressable>
  );
}

function releaseWebAsset(asset: TaskEvidenceAsset) {
  if (Platform.OS === 'web' && asset.webFile && asset.uri.startsWith('blob:')) {
    URL.revokeObjectURL(asset.uri);
  }
}

function getStatusPresentation(status: TaskStatus): {
  label: string;
  color: string;
  trackColor: string;
} {
  if (status === 'CERRADO') {
    return { label: 'Cerrada', color: '#52606D', trackColor: '#EEF1F4' };
  }
  if (status === 'COMPLETADA') {
    return { label: 'Completada', color: '#20845A', trackColor: '#E8F5EC' };
  }
  if (status === 'EN_PROCESO') {
    return { label: 'En proceso', color: '#A86A00', trackColor: '#FFF4D8' };
  }
  return { label: 'Pendiente', color: colors.danger, trackColor: '#FFF0F0' };
}

function formatDate(value: string): string {
  const isoDate = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (isoDate) return `${isoDate[3]}/${isoDate[2]}/${isoDate[1]}`;

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('es-CO', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

function formatCaptureDate(value: string): string {
  return new Intl.DateTimeFormat('es-CO', {
    timeZone: 'America/Bogota',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(value));
}

const styles = StyleSheet.create({
  section: {
    gap: spacing.medium,
  },
  loader: {
    padding: spacing.xxlarge,
  },
  noticeCard: {
    backgroundColor: colors.white,
    borderColor: colors.border,
    borderRadius: radius.large,
    borderWidth: 1,
    gap: spacing.small,
    padding: spacing.large,
  },
  noticeTitle: {
    color: colors.text,
    fontSize: typography.body,
    fontWeight: '800',
  },
  bodyText: {
    color: colors.textSecondary,
    fontSize: typography.caption,
    lineHeight: 21,
  },
  retryText: {
    color: colors.primary,
    fontSize: typography.caption,
    fontWeight: '800',
    paddingVertical: spacing.xsmall,
  },
  taskList: {
    gap: spacing.medium,
  },
  taskFilterBar: { alignItems: 'center', flexDirection: 'row', gap: spacing.small, paddingBottom: spacing.xsmall, paddingRight: spacing.medium },
  taskFilterChip: { alignItems: 'center', borderRadius: radius.pill, borderWidth: 1, justifyContent: 'center', minHeight: 40, paddingHorizontal: spacing.medium },
  taskFilterChipSelected: { elevation: 2, shadowColor: '#261919', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.16, shadowRadius: 4 },
  taskFilterText: { fontSize: typography.caption, fontWeight: '800' },
  taskPagination: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', paddingVertical: spacing.small },
  taskPaginationActions: { alignItems: 'center', flexDirection: 'row', gap: spacing.small },
  taskPaginationLabel: { color: colors.textMuted, fontSize: typography.caption },
  taskPageButton: { alignItems: 'center', backgroundColor: colors.white, borderColor: colors.border, borderRadius: radius.small, borderWidth: 1, height: 36, justifyContent: 'center', width: 40 },
  taskPageButtonDisabled: { opacity: 0.45 },
  taskPageButtonText: { color: colors.text, fontSize: 20 },
  dropZone: { alignItems: 'center', backgroundColor: '#FFFAFA', borderColor: '#E9CACA', borderRadius: radius.medium, borderStyle: 'dashed', borderWidth: 1, justifyContent: 'center', marginBottom: spacing.medium, minHeight: 78, padding: spacing.medium },
  dropZoneTitle: { color: colors.text, fontSize: typography.small, fontWeight: '800' },
  dropZoneCaption: { color: colors.textMuted, fontSize: typography.overline, marginTop: 4 },
  taskCard: {
    backgroundColor: colors.white,
    borderColor: colors.border,
    borderRadius: radius.large,
    borderWidth: 1,
    gap: spacing.medium,
    padding: spacing.medium,
  },
  taskCardPressed: {
    opacity: 0.82,
  },
  taskCardHeader: {
    alignItems: 'flex-start',
    flexDirection: 'row',
    gap: spacing.small,
    justifyContent: 'space-between',
  },
  taskCardTitle: {
    color: colors.text,
    flex: 1,
    fontSize: typography.body,
    fontWeight: '800',
    lineHeight: 22,
  },
  statusBadge: {
    alignItems: 'center',
    borderRadius: radius.pill,
    flexDirection: 'row',
    gap: spacing.xsmall,
    paddingHorizontal: spacing.small,
    paddingVertical: spacing.xsmall,
  },
  statusBadgeText: {
    fontSize: typography.overline,
    fontWeight: '800',
  },
  statusDot: {
    borderRadius: radius.pill,
    height: 8,
    width: 8,
  },
  taskCardFooter: {
    alignItems: 'center',
    borderTopColor: colors.border,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    gap: spacing.medium,
    paddingTop: spacing.small,
  },
  taskCardDate: {
    color: colors.textMuted,
    flex: 1,
    fontSize: typography.small,
  },
  taskCardEvidence: {
    color: colors.textSecondary,
    fontSize: typography.small,
    fontWeight: '600',
  },
  taskCardArrow: {
    fontSize: 26,
    lineHeight: 28,
  },
  emptyCard: {
    alignItems: 'center',
    backgroundColor: colors.white,
    borderColor: colors.border,
    borderRadius: radius.large,
    borderWidth: 1,
    gap: spacing.small,
    padding: spacing.xxlarge,
  },
  emptyIcon: {
    alignItems: 'center',
    backgroundColor: '#E8F5EC',
    borderRadius: radius.pill,
    height: 48,
    justifyContent: 'center',
    marginBottom: spacing.small,
    width: 48,
  },
  emptyIconText: {
    color: '#20845A',
    fontSize: typography.heading,
    fontWeight: '800',
  },
  backButton: {
    alignSelf: 'flex-start',
    minHeight: 42,
    justifyContent: 'center',
    paddingRight: spacing.medium,
  },
  backButtonText: {
    color: colors.primary,
    fontSize: typography.caption,
    fontWeight: '800',
  },
  detailHero: {
    backgroundColor: colors.navy,
    borderRadius: radius.large,
    gap: spacing.medium,
    padding: spacing.large,
  },
  detailHeroTop: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  detailEyebrow: {
    color: colors.whiteMuted,
    fontSize: typography.overline,
    fontWeight: '800',
    letterSpacing: 1,
  },
  detailTitle: {
    color: colors.white,
    fontSize: typography.heading,
    fontWeight: '800',
    lineHeight: 27,
  },
  detailDate: {
    color: colors.whiteMuted,
    fontSize: typography.small,
  },
  progressTrack: {
    borderRadius: radius.pill,
    height: 5,
    overflow: 'hidden',
  },
  progressFill: {
    borderRadius: radius.pill,
    height: 5,
    width: '100%',
  },
  detailCard: {
    backgroundColor: colors.white,
    borderColor: colors.border,
    borderRadius: radius.large,
    borderWidth: 1,
    gap: spacing.small,
    padding: spacing.medium,
  },
  cardLabel: {
    color: colors.textMuted,
    fontSize: typography.overline,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  detailDescription: {
    color: colors.text,
    fontSize: typography.caption,
    lineHeight: 22,
  },
  relatedNoveltyList: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xsmall,
  },
  relatedNovelty: {
    backgroundColor: '#FFF1F1',
    borderRadius: radius.small,
    paddingHorizontal: spacing.small,
    paddingVertical: spacing.xsmall,
  },
  relatedNoveltyText: {
    color: colors.primary,
    fontSize: typography.small,
    fontWeight: '700',
  },
  evidenceSection: {
    backgroundColor: colors.white,
    borderColor: colors.border,
    borderRadius: radius.large,
    borderWidth: 1,
    gap: spacing.medium,
    padding: spacing.medium,
  },
  evidenceSectionHeader: {
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  cardTitle: {
    color: colors.text,
    fontSize: typography.body,
    fontWeight: '800',
  },
  evidenceHint: {
    color: colors.textMuted,
    fontSize: typography.small,
    marginTop: 2,
  },
  preparingVideo: {
    alignItems: 'center',
    backgroundColor: '#FFF0F0',
    borderRadius: radius.medium,
    flexDirection: 'row',
    gap: spacing.small,
    padding: spacing.medium,
  },
  preparingVideoText: {
    color: colors.primary,
    fontSize: typography.small,
    fontWeight: '700',
  },
  attachSmallButton: {
    alignItems: 'center',
    backgroundColor: '#FFF0F0',
    borderRadius: radius.medium,
    justifyContent: 'center',
    minHeight: 42,
    paddingHorizontal: spacing.medium,
  },
  attachSmallButtonText: {
    color: colors.primary,
    fontSize: typography.small,
    fontWeight: '800',
  },
  selectedEvidence: {
    borderTopColor: colors.border,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: spacing.medium,
    paddingTop: spacing.medium,
  },
  queuedEvidenceRow: {
    backgroundColor: '#F5F7FA',
    borderColor: colors.border,
    borderRadius: radius.medium,
    borderWidth: 1,
    gap: spacing.xsmall,
    padding: spacing.small,
  },
  queuedEvidenceName: {
    color: colors.text,
    fontSize: typography.small,
    fontWeight: '700',
  },
  queuedEvidenceStatus: {
    color: '#1769AA',
    fontSize: typography.overline,
    fontWeight: '800',
  },
  previewGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.small,
  },
  previewCard: {
    backgroundColor: '#FFFAFA',
    borderColor: colors.border,
    borderRadius: radius.medium,
    borderWidth: 1,
    overflow: 'hidden',
    width: '47%',
  },
  previewImage: {
    backgroundColor: colors.background,
    height: 112,
    width: '100%',
  },
  watermarkPreview: {
    alignSelf: 'flex-end',
    backgroundColor: 'rgba(12, 20, 30, 0.88)',
    borderRadius: radius.small,
    bottom: 4,
    maxWidth: '100%',
    paddingHorizontal: 4,
    paddingVertical: 2,
    position: 'absolute',
    right: 4,
  },
  watermarkPreviewText: {
    color: colors.white,
    fontSize: 9,
    fontWeight: '700',
  },
  videoPreview: {
    alignItems: 'center',
    backgroundColor: colors.navy,
    gap: spacing.xsmall,
    height: 112,
    justifyContent: 'center',
  },
  videoPreviewIcon: {
    color: colors.white,
    fontSize: 30,
  },
  videoPreviewLabel: {
    color: colors.whiteMuted,
    fontSize: typography.overline,
    fontWeight: '800',
  },
  removeEvidenceButton: {
    alignItems: 'center',
    backgroundColor: colors.white,
    borderRadius: radius.pill,
    elevation: 2,
    height: 30,
    justifyContent: 'center',
    position: 'absolute',
    right: spacing.xsmall,
    top: spacing.xsmall,
    width: 30,
  },
  removeEvidenceText: {
    color: colors.danger,
    fontSize: 22,
    lineHeight: 25,
  },
  previewName: {
    color: colors.textSecondary,
    fontSize: typography.overline,
    paddingHorizontal: spacing.small,
    paddingVertical: spacing.xsmall,
  },
  actionError: {
    color: colors.danger,
    fontSize: typography.small,
    fontWeight: '600',
  },
  actionSuccess: {
    color: '#20845A',
    fontSize: typography.small,
    fontWeight: '700',
  },
  completionBackdrop: {
    alignItems: 'center',
    backgroundColor: 'rgba(12, 27, 45, 0.62)',
    flex: 1,
    justifyContent: 'center',
    padding: spacing.large,
  },
  completionCard: {
    alignItems: 'center',
    backgroundColor: colors.white,
    borderRadius: radius.large,
    gap: spacing.medium,
    maxWidth: 420,
    padding: spacing.large,
    width: '100%',
  },
  confirmationCard: {
    backgroundColor: colors.white,
    borderRadius: radius.large,
    gap: spacing.medium,
    maxWidth: 420,
    padding: spacing.large,
    width: '100%',
  },
  completionIcon: {
    alignItems: 'center',
    backgroundColor: '#FFF0F0',
    borderRadius: radius.pill,
    height: 76,
    justifyContent: 'center',
    width: 76,
  },
  completionEmoji: {
    fontSize: 42,
  },
  completionTitle: {
    color: colors.text,
    fontSize: typography.heading,
    fontWeight: '800',
    textAlign: 'center',
  },
  completionMessage: {
    color: colors.textSecondary,
    fontSize: typography.caption,
    lineHeight: 23,
    textAlign: 'center',
  },
  confirmationTitle: {
    color: colors.text,
    fontSize: typography.heading,
    fontWeight: '800',
    textAlign: 'center',
  },
  confirmationMessage: {
    color: colors.textSecondary,
    fontSize: typography.caption,
    lineHeight: 23,
    textAlign: 'center',
  },
  confirmationActions: {
    flexDirection: 'row',
    gap: spacing.small,
    marginTop: spacing.small,
  },
  confirmationSecondaryButton: {
    alignItems: 'center',
    backgroundColor: colors.whiteMuted,
    borderRadius: radius.medium,
    flex: 1,
    justifyContent: 'center',
    minHeight: 48,
    paddingHorizontal: spacing.medium,
  },
  confirmationSecondaryButtonText: {
    color: colors.textSecondary,
    fontSize: typography.caption,
    fontWeight: '700',
  },
  confirmationPrimaryButton: {
    alignItems: 'center',
    backgroundColor: colors.primary,
    borderRadius: radius.medium,
    flex: 1,
    justifyContent: 'center',
    minHeight: 48,
    paddingHorizontal: spacing.medium,
  },
  confirmationPrimaryButtonText: {
    color: colors.white,
    fontSize: typography.caption,
    fontWeight: '800',
  },
  pickerBackdrop: {
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
    flex: 1,
    justifyContent: 'flex-end',
  },
  pickerSheet: {
    backgroundColor: colors.white,
    borderTopLeftRadius: radius.large,
    borderTopRightRadius: radius.large,
    gap: spacing.small,
    paddingBottom: spacing.xxlarge,
    paddingHorizontal: spacing.large,
    paddingTop: spacing.medium,
  },
  pickerHandle: {
    alignSelf: 'center',
    backgroundColor: colors.border,
    borderRadius: radius.pill,
    height: 4,
    marginBottom: spacing.small,
    width: 42,
  },
  sourceButton: {
    alignItems: 'center',
    backgroundColor: '#FFFAFA',
    borderColor: colors.border,
    borderRadius: radius.medium,
    borderWidth: 1,
    flexDirection: 'row',
    gap: spacing.medium,
    minHeight: 58,
    paddingHorizontal: spacing.medium,
  },
  sourceIcon: {
    alignItems: 'center',
    backgroundColor: '#FFF0F0',
    borderRadius: radius.small,
    height: 38,
    justifyContent: 'center',
    width: 38,
  },
  sourceIconText: {
    color: colors.primary,
    fontSize: typography.body,
    fontWeight: '800',
  },
  sourceButtonText: {
    color: colors.text,
    flex: 1,
    fontSize: typography.caption,
    fontWeight: '700',
  },
  sourceArrow: {
    color: colors.textMuted,
    fontSize: 26,
  },
  cancelButton: {
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
  },
  cancelButtonText: {
    color: colors.textSecondary,
    fontSize: typography.caption,
    fontWeight: '700',
  },
});

import { useState } from 'react';
import { Alert, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import { getApiErrorMessage } from '../services/authService';
import {
  accountSecurityService,
  type AccountSecurityStatus,
} from '../services/accountSecurityService';
import { colors, radius, spacing, typography } from '../theme';
import { AppButton } from './AppButton';
import { SectionHeading } from './SectionHeading';

export function AccountSecuritySection() {
  const [identificacion, setIdentificacion] = useState('');
  const [status, setStatus] = useState<AccountSecurityStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const consult = async () => {
    const normalized = identificacion.trim();
    if (!normalized) {
      setError('Ingresa la identificación del usuario.');
      setStatus(null);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await accountSecurityService.consult(normalized);
      setStatus(result);
      setIdentificacion(result.identificacion);
    } catch (cause) {
      setStatus(null);
      setError(getApiErrorMessage(cause, 'No se pudo consultar la cuenta.'));
    } finally {
      setBusy(false);
    }
  };

  const changeLock = () => {
    if (!status) return;
    const action = status.bloqueada ? 'desbloquear' : 'bloquear por 15 minutos';
    const perform = async () => {
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        const result = status.bloqueada
          ? await accountSecurityService.unlock(status.identificacion)
          : await accountSecurityService.lock(status.identificacion);
        setStatus(result);
        setNotice(result.mensaje);
      } catch (cause) {
        setError(getApiErrorMessage(cause, 'No se pudo actualizar el bloqueo.'));
      } finally {
        setBusy(false);
      }
    };

    const confirm = () => {
      if (Platform.OS === 'web') {
        if (window.confirm(`¿Confirmas ${action} la cuenta ${status.identificacion}?`)) {
          void perform();
        }
      } else {
        Alert.alert(
          'Confirmar acción',
          `¿Confirmas ${action} la cuenta ${status.identificacion}?`,
          [
            { text: 'Cancelar', style: 'cancel' },
            { text: status.bloqueada ? 'Desbloquear' : 'Bloquear', onPress: () => void perform() },
          ],
        );
      }
    };
    confirm();
  };

  return (
    <View style={styles.container}>
      <SectionHeading
        title="Desbloqueo de cuenta"
        supportingText="Consulta el estado de acceso de un usuario. Puedes bloquearlo durante 15 minutos o levantar un bloqueo activo."
      />
      <View style={styles.card}>
        <Text style={styles.label}>Identificación del usuario</Text>
        <TextInput
          accessibilityLabel="Identificación del usuario"
          autoCapitalize="none"
          keyboardType="number-pad"
          maxLength={64}
          onChangeText={(value) => {
            setIdentificacion(value.replace(/[^0-9A-Za-z-]/g, ''));
            setStatus(null);
            setNotice(null);
            setError(null);
          }}
          onSubmitEditing={() => void consult()}
          placeholder="Ingresa la identificación"
          placeholderTextColor={colors.textMuted}
          style={styles.input}
          value={identificacion}
        />
        <AppButton title="Consultar" onPress={() => void consult()} loading={busy} />
        {status ? (
          <View style={[styles.statusCard, status.bloqueada ? styles.locked : styles.unlocked]}>
            <Text style={styles.statusTitle}>
              {status.bloqueada ? 'Cuenta bloqueada' : 'Cuenta desbloqueada'}
            </Text>
            <Text style={styles.statusCopy}>{status.mensaje}</Text>
            {status.bloqueada && status.bloqueada_hasta ? (
              <Text style={styles.statusCopy}>
                Bloqueada hasta: {new Date(status.bloqueada_hasta).toLocaleString()}
              </Text>
            ) : null}
            <AppButton
              title={status.bloqueada ? 'Desbloquear cuenta' : 'Bloquear por 15 minutos'}
              onPress={changeLock}
              loading={busy}
            />
          </View>
        ) : null}
        {notice ? <Text accessibilityRole="alert" style={styles.success}>{notice}</Text> : null}
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: spacing.large, width: '100%', maxWidth: 760, alignSelf: 'center' },
  card: { backgroundColor: colors.white, borderColor: colors.border, borderRadius: radius.large, borderWidth: 1, gap: spacing.medium, padding: spacing.large },
  label: { color: colors.text, fontSize: typography.caption, fontWeight: '700' },
  input: { backgroundColor: '#FFFAFA', borderColor: colors.border, borderRadius: radius.medium, borderWidth: 1, color: colors.text, fontSize: typography.body, minHeight: 52, paddingHorizontal: spacing.medium },
  statusCard: { borderRadius: radius.medium, gap: spacing.small, padding: spacing.medium },
  locked: { backgroundColor: '#FFF4E5', borderColor: '#E9B949', borderWidth: 1 },
  unlocked: { backgroundColor: '#EFF8F1', borderColor: '#9AC9A4', borderWidth: 1 },
  statusTitle: { color: colors.text, fontSize: typography.body, fontWeight: '800' },
  statusCopy: { color: colors.textSecondary, fontSize: typography.caption },
  error: { color: colors.danger, fontSize: typography.caption },
  success: { color: colors.success, fontSize: typography.caption, fontWeight: '700' },
});

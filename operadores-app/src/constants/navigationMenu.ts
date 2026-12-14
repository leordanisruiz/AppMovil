import { Linking, Platform } from 'react-native';

export type PortalSection =
  | 'inicio'
  | 'novedades'
  | 'tareas'
  | 'tareas-creadas'
  | 'asignacion-tareas'
  | 'mis-datos'
  | 'evidencias'
  | 'desbloqueo-cuenta'
  | 'cambiar-contrasena'
  | 'crear-usuario';

export type MenuItemValue = PortalSection | 'programacion';

type MenuItem = {
  label: string;
  value: MenuItemValue;
  description: string;
  icon?: string;
};

const menuItems: MenuItem[] = [
  { label: 'Inicio', value: 'inicio', description: 'Resumen del portal' },
  { label: 'Novedades', value: 'novedades', description: 'Comunicados y avisos' },
  { label: 'Evidencias', value: 'evidencias', description: 'Galería de archivos', icon: '▧' },
  { label: 'Tareas', value: 'tareas', description: 'Actividades asignadas', icon: '☑' },
  {
    label: 'Tu Programación',
    value: 'programacion',
    description: 'Programación enlinea desde la web de suma',
    icon: '▦',
  },
  {
    label: 'Tareas creadas',
    value: 'tareas-creadas',
    description: 'Seguimiento a tus asignaciones',
    icon: '▤',
  },
  {
    label: 'Asignación de tareas',
    value: 'asignacion-tareas',
    description: 'Crear actividades para operadores',
    icon: '＋',
  },
  { label: 'Mis datos', value: 'mis-datos', description: 'Perfil del Usuario' },
  { label: 'Desbloqueo de cuenta', value: 'desbloqueo-cuenta', description: 'Gestionar bloqueos de acceso', icon: '⌑' },
  { label: 'Cambiar Contraseña', value: 'cambiar-contrasena', description: 'Restablecer clave administrativa', icon: '⌑' },
  { label: 'Crear usuario', value: 'crear-usuario', description: 'Habilitar personal en la plataforma', icon: '＋' },
];

export function getVisibleMenuItems(
  canAssignTasks: boolean,
  isOperator: boolean,
  canCreateTasks: boolean = canAssignTasks,
  canManageSecurity: boolean = false,
): MenuItem[] {
  if (canManageSecurity) return menuItems;

  return menuItems.filter(
    (item) =>
      (item.value !== 'asignacion-tareas' || canCreateTasks) &&
      (item.value !== 'novedades' || isOperator) &&
      (item.value !== 'programacion' || isOperator) &&
      (item.value !== 'tareas' || !canAssignTasks) &&
      (item.value !== 'tareas-creadas' || canAssignTasks) &&
      (item.value !== 'desbloqueo-cuenta' || canManageSecurity) &&
      (item.value !== 'cambiar-contrasena' || canManageSecurity) &&
      (item.value !== 'crear-usuario' || canManageSecurity),
  );
}

export async function openSchedulePage(): Promise<void> {
  const url = 'https://www.sumasas.com/user/';
  if (Platform.OS === 'web') {
    window.location.assign(url);
  } else {
    await Linking.openURL(url);
  }
}

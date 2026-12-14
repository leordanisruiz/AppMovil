import { httpClient } from '../api/httpClient';

export type AccountSecurityStatus = {
  identificacion: string;
  bloqueada: boolean;
  bloqueada_hasta: string | null;
  motivo: string | null;
  mensaje: string;
};

export type AdministrativeAccountStatus = {
  identificacion: string;
  nombre_completo: string;
  mensaje: string;
};

export type UserAccountLookup = {
  identificacion: string;
  nombre_completo: string;
  tipo_personal: 'ADMINISTRATIVO' | 'OPERADOR';
  tiene_codigo_operador: boolean;
  ya_tiene_usuario: boolean;
  puede_crear: boolean;
  mensaje: string;
};

export type UserAccountRole = 1 | 2 | 3;

export const accountSecurityService = {
  async consult(identificacion: string): Promise<AccountSecurityStatus> {
    const response = await httpClient.post<AccountSecurityStatus>(
      '/security/accounts/consultar',
      { identificacion },
    );
    return response.data;
  },

  async lock(identificacion: string): Promise<AccountSecurityStatus> {
    const response = await httpClient.post<AccountSecurityStatus>(
      '/security/accounts/bloquear',
      { identificacion },
    );
    return response.data;
  },

  async unlock(identificacion: string): Promise<AccountSecurityStatus> {
    const response = await httpClient.post<AccountSecurityStatus>(
      '/security/accounts/desbloquear',
      { identificacion },
    );
    return response.data;
  },

  async consultAdministrativeAccount(
    identificacion: string,
  ): Promise<AdministrativeAccountStatus> {
    const response = await httpClient.post<AdministrativeAccountStatus>(
      '/security/passwords/consultar',
      { identificacion },
    );
    return response.data;
  },

  async changeAdministrativePassword(
    identificacion: string,
    nueva_contrasena: string,
    confirmar_contrasena: string,
  ): Promise<{ identificacion: string; mensaje: string }> {
    const response = await httpClient.post<{ identificacion: string; mensaje: string }>(
      '/security/passwords/cambiar',
      { identificacion, nueva_contrasena, confirmar_contrasena },
    );
    return response.data;
  },

  async consultUserAccount(identificacion: string): Promise<UserAccountLookup> {
    const response = await httpClient.post<UserAccountLookup>(
      '/security/users/consultar',
      { identificacion },
    );
    return response.data;
  },

  async createUserAccount(
    identificacion: string,
    rol_id: UserAccountRole,
    confirmar_operador_sin_codigo: boolean,
  ): Promise<{ identificacion: string; rol_id: UserAccountRole; mensaje: string }> {
    const response = await httpClient.post<{
      identificacion: string;
      rol_id: UserAccountRole;
      mensaje: string;
    }>('/security/users/crear', {
      identificacion,
      rol_id,
      confirmar_operador_sin_codigo,
    });
    return response.data;
  },
};

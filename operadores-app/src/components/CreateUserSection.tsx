import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { getApiErrorMessage } from '../services/authService';
import {
  accountSecurityService,
  type UserAccountLookup,
  type UserAccountRole,
} from '../services/accountSecurityService';
import { colors, radius, spacing, typography } from '../theme';
import { AppButton } from './AppButton';
import { SectionHeading } from './SectionHeading';

const roleOptions: { id: UserAccountRole; label: string }[] = [
  { id: 1, label: '1 · Admin' },
  { id: 2, label: '2 · Administrativo' },
  { id: 3, label: '3 · Operador' },
];

export function CreateUserSection() {
  const [identificacion, setIdentificacion] = useState('');
  const [account, setAccount] = useState<UserAccountLookup | null>(null);
  const [selectedRole, setSelectedRole] = useState<UserAccountRole>(1);
  const [operatorConfirmed, setOperatorConfirmed] = useState(false);
  const [created, setCreated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const consult = async () => {
    const normalized = identificacion.trim();
    if (!normalized) {
      setError('Ingresa la identificación del usuario.');
      setAccount(null);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    setAccount(null);
    setOperatorConfirmed(false);
    setCreated(false);
    try {
      const result = await accountSecurityService.consultUserAccount(normalized);
      setAccount(result);
      setIdentificacion(result.identificacion);
      setSelectedRole(result.tipo_personal === 'OPERADOR' ? 3 : 1);
    } catch (cause) {
      setError(getApiErrorMessage(cause, 'No se pudo consultar la identificación.'));
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    if (!account?.puede_crear || created) return;
    if (account.tipo_personal === 'OPERADOR' && !operatorConfirmed) {
      setError('Confirma primero que deseas crear usuario para este operador sin código.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await accountSecurityService.createUserAccount(
        account.identificacion,
        selectedRole,
        operatorConfirmed,
      );
      setCreated(true);
      setNotice(result.mensaje);
    } catch (cause) {
      setError(getApiErrorMessage(cause, 'No se pudo crear el usuario.'));
    } finally {
      setBusy(false);
    }
  };

  const isOperator = account?.tipo_personal === 'OPERADOR';
  const canSelectRole = (role: UserAccountRole) =>
    isOperator ? role === 3 : role !== 3;

  return (
    <View style={styles.container}>
      <SectionHeading
        title="Crear usuario"
        supportingText="Crea cuentas para personal activo sin código de operador. Esta opción está restringida al Super Admin."
      />
      <View style={styles.card}>
        <Text style={styles.label}>Identificación</Text>
        <TextInput
          accessibilityLabel="Identificación del usuario"
          autoCapitalize="none"
          keyboardType="number-pad"
          maxLength={64}
          onChangeText={(value) => {
            setIdentificacion(value.replace(/[^0-9A-Za-z-]/g, ''));
            setAccount(null);
            setOperatorConfirmed(false);
            setCreated(false);
            setError(null);
            setNotice(null);
          }}
          onSubmitEditing={() => void consult()}
          placeholder="Ingresa la identificación"
          placeholderTextColor={colors.textMuted}
          style={styles.input}
          value={identificacion}
        />
        <AppButton title="Consultar" onPress={() => void consult()} loading={busy} />

        {account ? (
          <View style={styles.resultCard}>
            <Text style={styles.resultTitle}>{account.nombre_completo}</Text>
            <Text style={styles.bodyText}>Identificación: {account.identificacion}</Text>
            <Text style={styles.bodyText}>{account.mensaje}</Text>

            {account.puede_crear && isOperator && !operatorConfirmed ? (
              <View style={styles.confirmPanel}>
                <Text style={styles.confirmText}>
                  El usuario a registrar es un Operador, el cual no tiene código. ¿Desea crearle usuario?
                </Text>
                <View style={styles.confirmActions}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setAccount(null);
                      setNotice('No se creó el usuario.');
                    }}
                    style={[styles.confirmButton, styles.cancelButton]}
                  >
                    <Text style={styles.cancelText}>No, cancelar</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setOperatorConfirmed(true)}
                    style={[styles.confirmButton, styles.acceptButton]}
                  >
                    <Text style={styles.acceptText}>Sí, continuar</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {account.puede_crear && (!isOperator || operatorConfirmed) ? (
              <View style={styles.rolePanel}>
                <Text style={styles.label}>Rol en la plataforma</Text>
                <View style={styles.roles}>
                  {roleOptions.map((role) => {
                    const enabled = canSelectRole(role.id);
                    const selected = selectedRole === role.id;
                    return (
                      <Pressable
                        accessibilityRole="radio"
                        accessibilityState={{ checked: selected, disabled: !enabled }}
                        disabled={!enabled || busy || created}
                        key={role.id}
                        onPress={() => setSelectedRole(role.id)}
                        style={[
                          styles.roleOption,
                          selected && styles.roleSelected,
                          !enabled && styles.roleDisabled,
                        ]}
                      >
                        <Text style={[styles.roleText, selected && styles.roleTextSelected]}>
                          {role.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
                <Text style={styles.hint}>
                  La contraseña inicial será los últimos 6 dígitos de la identificación.
                </Text>
                <AppButton
                  title="Crear usuario"
                  onPress={() => void create()}
                  loading={busy}
                  disabled={created}
                />
              </View>
            ) : null}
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
  resultCard: { backgroundColor: '#FFFAFA', borderColor: colors.border, borderRadius: radius.medium, borderWidth: 1, gap: spacing.medium, padding: spacing.medium },
  resultTitle: { color: colors.text, fontSize: typography.body, fontWeight: '800' },
  bodyText: { color: colors.textSecondary, fontSize: typography.caption, lineHeight: 21 },
  confirmPanel: { backgroundColor: '#FFF4E5', borderColor: '#E9B949', borderRadius: radius.medium, borderWidth: 1, gap: spacing.medium, padding: spacing.medium },
  confirmText: { color: colors.text, fontSize: typography.caption, fontWeight: '700', lineHeight: 21 },
  confirmActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.small },
  confirmButton: { alignItems: 'center', borderRadius: radius.medium, justifyContent: 'center', minHeight: 44, paddingHorizontal: spacing.medium },
  cancelButton: { backgroundColor: colors.white, borderColor: colors.border, borderWidth: 1 },
  acceptButton: { backgroundColor: colors.primary },
  cancelText: { color: colors.text, fontWeight: '700' },
  acceptText: { color: colors.white, fontWeight: '700' },
  rolePanel: { gap: spacing.medium },
  roles: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.small },
  roleOption: { backgroundColor: colors.white, borderColor: colors.border, borderRadius: radius.medium, borderWidth: 1, minHeight: 46, justifyContent: 'center', paddingHorizontal: spacing.medium },
  roleSelected: { backgroundColor: '#FFF0F0', borderColor: colors.primary },
  roleDisabled: { opacity: 0.42 },
  roleText: { color: colors.textSecondary, fontSize: typography.caption, fontWeight: '700' },
  roleTextSelected: { color: colors.primary },
  hint: { color: colors.textMuted, fontSize: typography.small, lineHeight: 19 },
  error: { color: colors.danger, fontSize: typography.caption },
  success: { color: colors.success, fontSize: typography.caption, fontWeight: '700', lineHeight: 21 },
});

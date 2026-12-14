import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { getApiErrorMessage } from '../services/authService';
import { accountSecurityService, type AdministrativeAccountStatus } from '../services/accountSecurityService';
import { colors, radius, spacing, typography } from '../theme';
import { AppButton } from './AppButton';
import { SectionHeading } from './SectionHeading';

export function ChangeAdministrativePasswordSection() {
  const [identificacion, setIdentificacion] = useState('');
  const [account, setAccount] = useState<AdministrativeAccountStatus | null>(null);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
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
    setPassword('');
    setConfirmation('');
    try {
      const result = await accountSecurityService.consultAdministrativeAccount(normalized);
      setAccount(result);
      setIdentificacion(result.identificacion);
      setNotice(result.mensaje);
    } catch (cause) {
      setError(getApiErrorMessage(cause, 'No se pudo consultar la cuenta.'));
    } finally {
      setBusy(false);
    }
  };

  const changePassword = async () => {
    if (!account) return;
    if (!/^[0-9]{6}$/.test(password)) {
      setError('La contraseña debe tener exactamente 6 números.');
      return;
    }
    if (password !== confirmation) {
      setError('La contraseña y su confirmación no coinciden.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await accountSecurityService.changeAdministrativePassword(
        account.identificacion,
        password,
        confirmation,
      );
      setPassword('');
      setConfirmation('');
      setNotice(result.mensaje);
    } catch (cause) {
      setError(getApiErrorMessage(cause, 'No se pudo cambiar la contraseña.'));
    } finally {
      setBusy(false);
    }
  };

  const updateIdentification = (value: string) => {
    setIdentificacion(value.replace(/[^0-9A-Za-z-]/g, ''));
    setAccount(null);
    setPassword('');
    setConfirmation('');
    setError(null);
    setNotice(null);
  };

  const updatePassword = (value: string, setter: (next: string) => void) => {
    setter(value.replace(/\D/g, '').slice(0, 6));
    setError(null);
    setNotice(null);
  };

  return (
    <View style={styles.container}>
      <SectionHeading
        title="Cambiar Contraseña"
        supportingText="Disponible para cuentas administrativas registradas. No aplica a cuentas de operadores."
      />
      <View style={styles.card}>
        <Text style={styles.label}>Identificación del usuario</Text>
        <TextInput
          accessibilityLabel="Identificación del usuario"
          autoCapitalize="none"
          keyboardType="number-pad"
          maxLength={64}
          onChangeText={updateIdentification}
          onSubmitEditing={() => void consult()}
          placeholder="Ingresa la identificación"
          placeholderTextColor={colors.textMuted}
          style={styles.input}
          value={identificacion}
        />
        <AppButton title="Consultar usuario" onPress={() => void consult()} loading={busy} />
        {account ? (
          <View style={styles.accountPanel}>
            <Text style={styles.accountTitle}>Cuenta administrativa confirmada</Text>
            <Text style={styles.accountCopy}>{account.nombre_completo}</Text>
            <Text style={styles.accountCopy}>Identificación: {account.identificacion}</Text>
            <Text style={styles.label}>Nueva contraseña (6 números)</Text>
            <TextInput
              accessibilityLabel="Nueva contraseña"
              autoComplete="off"
              keyboardType="number-pad"
              maxLength={6}
              onChangeText={(value) => updatePassword(value, setPassword)}
              placeholder="Ingresa la nueva contraseña"
              placeholderTextColor={colors.textMuted}
              secureTextEntry
              style={styles.input}
              value={password}
            />
            <Text style={styles.label}>Confirmar nueva contraseña</Text>
            <TextInput
              accessibilityLabel="Confirmar nueva contraseña"
              autoComplete="off"
              keyboardType="number-pad"
              maxLength={6}
              onChangeText={(value) => updatePassword(value, setConfirmation)}
              placeholder="Repite la nueva contraseña"
              placeholderTextColor={colors.textMuted}
              secureTextEntry
              style={styles.input}
              value={confirmation}
            />
            <AppButton
              title="Guardar contraseña"
              onPress={() => void changePassword()}
              loading={busy}
              disabled={!password || !confirmation}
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
  accountPanel: { backgroundColor: '#EFF8F1', borderColor: '#9AC9A4', borderRadius: radius.medium, borderWidth: 1, gap: spacing.medium, padding: spacing.medium },
  accountTitle: { color: colors.text, fontSize: typography.body, fontWeight: '800' },
  accountCopy: { color: colors.textSecondary, fontSize: typography.caption },
  label: { color: colors.text, fontSize: typography.caption, fontWeight: '700' },
  input: { backgroundColor: '#FFFAFA', borderColor: colors.border, borderRadius: radius.medium, borderWidth: 1, color: colors.text, fontSize: typography.body, minHeight: 52, paddingHorizontal: spacing.medium },
  error: { color: colors.danger, fontSize: typography.caption },
  success: { color: colors.success, fontSize: typography.caption, fontWeight: '700' },
});

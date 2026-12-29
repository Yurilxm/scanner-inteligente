import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Pressable, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as Linking from 'expo-linking';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { makeStyles, useTheme } from '../theme';
import { listReminderDocuments } from '../db/database';
import { listProfiles } from '../db/profiles';
import { AppStateFlag } from '../utils/AppStateFlag';
import { notificationPermission, refreshAllReminders, requestNotificationPermissions } from '../utils/notifications';
import { appSetting } from '../utils/perfil';

function hasUpcomingBills(): boolean {
  return listProfiles().some(p => listReminderDocuments(p.id, 1).length > 0);
}

// Avisa que o Android está bloqueando os lembretes e leva a pessoa a permitir.
// onlyWithBills: na tela inicial, só incomoda quem tem conta a vencer.
export function NotificationNotice({ onlyWithBills = false }: { onlyWithBills?: boolean }) {
  const theme = useTheme();
  const styles = useStyles();
  const [blocked, setBlocked] = useState(false);
  const wasBlocked = useRef(false);

  const check = useCallback(async () => {
    try {
      const { granted } = await notificationPermission();
      // Acabou de permitir (aqui ou nas configurações do Android): garante os avisos das contas atuais
      if (granted && wasBlocked.current) await refreshAllReminders();
      wasBlocked.current = !granted;
      setBlocked(!granted && appSetting('notifications_enabled') === 'true' && (!onlyWithBills || hasUpcomingBills()));
    } catch (e) {
      console.warn('Permissão de notificação', e);
    }
  }, [onlyWithBills]);

  useFocusEffect(useCallback(() => { void check(); }, [check]));

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => { if (state === 'active') void check(); });
    return () => sub.remove();
  }, [check]);

  const allow = async () => {
    const { canAskAgain } = await notificationPermission();
    if (!canAskAgain) {
      // Já negou de vez: o Android não mostra mais a pergunta
      await Linking.openSettings();
      return;
    }
    // Evita que a pergunta do Android dispare a tela de bloqueio
    AppStateFlag.setRequestingPermission(true);
    try {
      await requestNotificationPermissions();
    } finally {
      setTimeout(() => AppStateFlag.setRequestingPermission(false), 1000);
    }
    await check();
  };

  if (!blocked) return null;

  return (
    <Pressable
      style={styles.box}
      onPress={() => { allow().catch(e => console.warn('Permissão de notificação', e)); }}
      accessibilityRole="button"
      accessibilityLabel="Notificações bloqueadas no celular. Permitir avisos de vencimento"
    >
      <MaterialCommunityIcons name="bell-off-outline" size={22} color={theme.colors.warning} />
      <View style={{ flex: 1 }}>
        <Text style={styles.title}>Você não será avisado dos vencimentos</Text>
        <Text style={styles.text}>As notificações do Control estão bloqueadas neste celular.</Text>
      </View>
      <Text style={styles.action}>Permitir</Text>
    </Pressable>
  );
}

const useStyles = makeStyles(theme => ({
  box: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.warning, backgroundColor: theme.colors.warningSoft, marginBottom: 16, alignSelf: 'stretch' },
  title: { color: theme.colors.warning, fontFamily: theme.fonts.bold, fontSize: 14 },
  text: { color: theme.colors.textSecondary, fontFamily: theme.fonts.regular, fontSize: 12, marginTop: 2 },
  action: { color: theme.colors.primary, fontFamily: theme.fonts.bold, fontSize: 14 },
}));

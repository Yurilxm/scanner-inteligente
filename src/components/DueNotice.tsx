import React, { useCallback, useState } from 'react';
import { Pressable, Text } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { makeStyles, useTheme } from '../theme';
import { countProfileDocuments, getCurrentProfile } from '../db/database';
import { listProfiles } from '../db/profiles';
import { dueSummary } from '../utils/due';

// Soma todas as gavetas; se o atraso está só em outra, o toque leva à lista de gavetas
function collect(): { text: string | null; inCurrent: boolean } {
  const total = { overdue: 0, dueToday: 0 };
  let inCurrent = false;
  for (const { id } of listProfiles()) {
    const { overdue, dueToday } = countProfileDocuments(id);
    total.overdue += overdue;
    total.dueToday += dueToday;
    if (id === getCurrentProfile() && overdue + dueToday > 0) inCurrent = true;
  }
  return { text: dueSummary(total), inCurrent };
}

// Aviso da tela inicial: contas vencidas ou que vencem hoje
export function DueNotice() {
  const theme = useTheme();
  const styles = useStyles();
  const [state, setState] = useState(collect);
  useFocusEffect(useCallback(() => { setState(collect()); }, []));

  if (!state.text) return null;
  return (
    <Pressable
      style={styles.box}
      onPress={() => router.push(state.inCurrent ? '/biblioteca' : '/perfis')}
      accessibilityLabel={`${state.text}. Ver contas`}
    >
      <MaterialCommunityIcons name="alert-circle-outline" size={22} color={theme.colors.danger} />
      <Text style={styles.text}>{state.text}</Text>
      <MaterialCommunityIcons name="chevron-right" size={20} color={theme.colors.danger} />
    </Pressable>
  );
}

const useStyles = makeStyles(theme => ({
  box: { width: '100%', maxWidth: 320, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.danger, backgroundColor: theme.colors.panel, marginBottom: 16 },
  text: { flex: 1, color: theme.colors.danger, fontFamily: theme.fonts.bold, fontSize: 14 },
}));

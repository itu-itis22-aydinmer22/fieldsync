import type { Actor } from '@fieldsync/sync-core';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { sessionStore } from './src/platform';
import { SignIn } from './src/SignIn';
import { color } from './src/ui';
import { Work } from './src/Work';

export default function App() {
  const [user, setUser] = useState<Actor | null | undefined>(undefined);
  useEffect(() => { void sessionStore.load().then((session) => setUser(session?.user ?? null), () => setUser(null)); }, []);

  // Unsent work stays in the user's encrypted database and is sent after the next sign-in.
  const signOut = async () => { await sessionStore.save(null); setUser(null); };

  return (
    <SafeAreaProvider>
      <SafeAreaView style={s.page}>
        <StatusBar style="dark" />
        <KeyboardAvoidingView style={s.column} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          {user === undefined ? null : user ? <Work key={user.id} user={user} onSignOut={signOut} /> : <SignIn onSignedIn={setUser} />}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.page },
  column: { flex: 1, width: '100%', maxWidth: 640, alignSelf: 'center' },
});

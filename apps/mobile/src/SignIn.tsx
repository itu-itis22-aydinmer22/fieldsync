import { HttpError, type Actor } from '@fieldsync/sync-core';
import { useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { api } from './api';
import { Button, color } from './ui';

export function SignIn({ onSignedIn }: { onSignedIn: (user: Actor) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      onSignedIn((await api.login(username.trim(), password)).user);
    } catch (e) {
      setError(e instanceof HttpError ? e.message : 'No connection. You need to be online to sign in.');
      setBusy(false);
    }
  };

  return (
    <View style={s.page}>
      <Text style={s.title}>FieldSync</Text>
      <Text style={s.lead}>Maintenance tasks that keep working without a signal.</Text>
      <Text style={s.label}>Username</Text>
      <TextInput accessibilityLabel="Username" style={s.input} autoCapitalize="none" autoCorrect={false} value={username} onChangeText={setUsername} />
      <Text style={s.label}>Password</Text>
      <TextInput accessibilityLabel="Password" style={s.input} secureTextEntry value={password} onChangeText={setPassword} onSubmitEditing={submit} />
      {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}
      <View style={{ height: 20 }} />
      <Button label={busy ? 'Signing in…' : 'Sign in'} onPress={submit} disabled={busy || !username || !password} />
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, justifyContent: 'center', padding: 24 },
  title: { fontSize: 34, fontWeight: '700', color: color.ink },
  lead: { fontSize: 17, color: color.muted, marginTop: 6, marginBottom: 20 },
  label: { fontSize: 15, fontWeight: '600', color: color.ink, marginTop: 14, marginBottom: 6 },
  input: { backgroundColor: color.card, borderWidth: 1, borderColor: color.line, borderRadius: 10, minHeight: 48, paddingHorizontal: 14, fontSize: 16, color: color.ink },
  error: { color: color.danger, fontSize: 15, marginTop: 14 },
});

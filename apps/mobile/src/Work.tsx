import type { Actor, Issue, TaskView } from '@fieldsync/sync-core';
import { useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { takePhoto } from './photo';
import { Button, color, Tag } from './ui';
import { useWork, type SyncState } from './useWork';

const STATUS = { open: 'Open', in_progress: 'In progress', done: 'Done' } as const;
const REASON: Record<string, string> = {
  already_claimed: 'Someone else took this task first.',
  not_assignee: 'This change was refused because the task is not yours.',
  status_went_backwards: 'The task was already further along.',
  note_changed_by_someone_else: 'Someone changed the note before yours arrived. Both versions are kept.',
};

export function Work({ user, onSignOut }: { user: Actor; onSignOut: () => void }) {
  const work = useWork(user);
  const [openId, setOpenId] = useState<string | null>(null);
  const pending = work.tasks?.reduce((n, t) => n + t.pending, 0) ?? 0;
  const selected = work.tasks?.find((t) => t.id === openId);

  return (
    <View style={{ flex: 1 }}>
      <View style={s.header}>
        <Text style={s.heading}>Tasks</Text>
        <Pressable accessibilityRole="button" onPress={onSignOut} hitSlop={12}><Text style={s.link}>Sign out {user.name}</Text></Pressable>
      </View>
      <SyncBar state={work.state} pending={pending} onRetry={work.sync} onSignIn={onSignOut} />
      {work.error ? <Text accessibilityRole="alert" style={s.error}>{work.error}</Text> : null}
      {!work.tasks ? (work.error ? null : <ActivityIndicator style={{ marginTop: 40 }} color={color.brand} />)
        : selected ? <Detail key={selected.id} task={selected} me={user} issues={work.issues.filter((i) => i.taskId === selected.id)} act={work.act} onBack={() => setOpenId(null)} />
        : <FlatList data={work.tasks} keyExtractor={(t) => t.id} contentContainerStyle={s.list}
            ListEmptyComponent={<Text style={s.muted}>No tasks yet. They appear here after the first sync.</Text>}
            renderItem={({ item }) => <Row task={item} me={user} flagged={work.issues.some((i) => i.taskId === item.id)} onPress={() => setOpenId(item.id)} />} />}
    </View>
  );
}

function SyncBar({ state, pending, onRetry, onSignIn }: { state: SyncState; pending: number; onRetry: () => void; onSignIn: () => void }) {
  const waiting = pending === 1 ? '1 change' : `${pending} changes`;
  const text = {
    synced: 'Everything is synced',
    syncing: pending ? `Sending ${waiting}…` : 'Checking for changes…',
    offline: pending ? `Offline. ${waiting} saved on this phone` : 'Offline. You can keep working',
    sign_in: `Sign in again to sync.${pending ? ` ${waiting} saved on this phone` : ''}`,
  }[state];
  const warn = state === 'offline' || state === 'sign_in';
  return (
    <View accessibilityLiveRegion="polite" style={[s.bar, { backgroundColor: warn ? color.warnSoft : color.brandSoft }]}>
      <Text style={[s.barText, { color: warn ? color.warn : color.brand }]}>{text}</Text>
      {warn ? <Pressable accessibilityRole="button" hitSlop={12} onPress={state === 'sign_in' ? onSignIn : onRetry}>
        <Text style={[s.barText, { color: color.warn, textDecorationLine: 'underline' }]}>{state === 'sign_in' ? 'Sign in' : 'Try now'}</Text>
      </Pressable> : null}
    </View>
  );
}

function Row({ task, me, flagged, onPress }: { task: TaskView; me: Actor; flagged: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.card, pressed && { opacity: 0.7 }]}>
      <Text style={s.title}>{task.title}</Text>
      <Text style={s.muted}>{task.location}{task.assigneeId ? `, ${task.assigneeId === me.id ? 'yours' : `taken by ${task.assigneeName}`}` : ''}</Text>
      <View style={s.tags}>
        <Tag tone={task.status === 'done' ? 'brand' : 'plain'}>{STATUS[task.status]}</Tag>
        {task.priority === 'high' ? <Tag tone="warn">Urgent</Tag> : null}
        {task.pending ? <Tag tone="warn">Not sent yet</Tag> : null}
        {flagged ? <Tag tone="warn">Needs a look</Tag> : null}
      </View>
    </Pressable>
  );
}

function Detail({ task, me, issues, act, onBack }: { task: TaskView; me: Actor; issues: Issue[]; act: ReturnType<typeof useWork>['act']; onBack: () => void }) {
  // The version the user started editing from, so a change that arrives meanwhile is caught as a conflict.
  const [draft, setDraft] = useState<{ text: string; base: number } | null>(null);
  const mine = task.assigneeId === me.id;

  const saveNote = async () => {
    if (!draft) return;
    await act((store) => store.editNote(task.id, draft.text, draft.base));
    setDraft(null);
  };
  const addPhoto = () => act(async (store) => {
    const photo = await takePhoto();
    if (photo) await store.addPhoto(task.id, photo.bytes, photo.sha256);
  });

  return (
    <ScrollView contentContainerStyle={s.list} keyboardShouldPersistTaps="handled">
      <Pressable accessibilityRole="button" onPress={onBack} hitSlop={12}><Text style={s.link}>All tasks</Text></Pressable>
      <Text style={s.heading}>{task.title}</Text>
      <Text style={s.muted}>{task.location}. {STATUS[task.status]}{task.assigneeName ? `, ${mine ? 'yours' : `taken by ${task.assigneeName}`}` : ''}</Text>

      {issues.map((issue) => (
        <View key={issue.opId} style={s.issue}>
          <Text style={s.issueText}>{REASON[issue.reason] ?? 'The server could not apply this change.'}</Text>
          {issue.body.kind === 'edit_note' ? <Text style={s.quote}>Your version: {issue.body.text}</Text> : null}
          <View style={s.actions}>
            {issue.body.kind === 'edit_note' ? <Button label="Use my version" onPress={() => act(async (store) => {
              if (issue.body.kind !== 'edit_note') return;
              await store.editNote(task.id, issue.body.text);
              await store.dismissIssue(issue.opId);
            })} /> : null}
            <Button quiet label={issue.body.kind === 'edit_note' ? 'Keep theirs' : 'OK'} onPress={() => act((store) => store.dismissIssue(issue.opId))} />
          </View>
        </View>
      ))}

      {!task.assigneeId ? <Button label="Take this task" onPress={() => act((store) => store.claim(task.id))} /> : null}
      {mine && task.status === 'open' ? <Button label="Start work" onPress={() => act((store) => store.setStatus(task.id, 'in_progress'))} /> : null}
      {mine && task.status === 'in_progress' ? <Button label="Mark as done" onPress={() => act((store) => store.setStatus(task.id, 'done'))} /> : null}

      <Text style={s.label}>Note for the next shift</Text>
      <TextInput accessibilityLabel="Note" multiline style={s.input} maxLength={4000} placeholder="What did you find?" placeholderTextColor={color.muted}
        value={draft?.text ?? task.note} onChangeText={(text) => setDraft((d) => ({ text, base: d?.base ?? task.noteVersion }))} />
      {draft ? <Button quiet label="Save note" onPress={saveNote} /> : null}

      <Text style={s.label}>Photos: {task.photoCount}</Text>
      <Button quiet label="Add a photo" onPress={addPhoto} />
    </ScrollView>
  );
}

const s = StyleSheet.create({
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 14 },
  heading: { fontSize: 26, fontWeight: '700', color: color.ink },
  link: { fontSize: 15, fontWeight: '600', color: color.brand },
  bar: { flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingHorizontal: 20, paddingVertical: 11 },
  barText: { fontSize: 15, fontWeight: '600', flexShrink: 1 },
  error: { color: color.danger, fontSize: 15, paddingHorizontal: 20, paddingTop: 12 },
  list: { padding: 20, gap: 12 },
  card: { backgroundColor: color.card, borderRadius: 12, borderWidth: 1, borderColor: color.line, padding: 16 },
  title: { fontSize: 17, fontWeight: '600', color: color.ink },
  muted: { fontSize: 15, color: color.muted, marginTop: 2 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10 },
  issue: { backgroundColor: color.warnSoft, borderRadius: 12, padding: 16, gap: 10 },
  issueText: { fontSize: 15, fontWeight: '600', color: color.warn },
  quote: { fontSize: 15, color: color.ink },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  label: { fontSize: 15, fontWeight: '600', color: color.ink, marginTop: 10 },
  input: { backgroundColor: color.card, borderWidth: 1, borderColor: color.line, borderRadius: 10, minHeight: 96, padding: 14, fontSize: 16, color: color.ink, textAlignVertical: 'top' },
});

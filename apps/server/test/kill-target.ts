/** Writes notes as fast as it can and reports each one after it is saved. The parent kills it. */
import { randomUUID } from 'node:crypto';
import { LocalStore } from '@fieldsync/sync-core';
import { NodeSqlite } from './sqlite';

const [path, taskId] = process.argv.slice(2) as [string, string];
const store = await LocalStore.open(new NodeSqlite(path), { id: 'me', name: 'Me' }, randomUUID);
await store.applyPage({ cursor: 1, hasMore: false, tasks: [{ id: taskId, title: '', location: '', priority: 'normal', status: 'open', assigneeId: null, assigneeName: null, note: '', noteVersion: 0, photoCount: 0, seq: 1 }] });
for (;;) process.send!(await store.editNote(taskId, 'x'));

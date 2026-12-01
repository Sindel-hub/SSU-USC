import { auth, db } from '../firebase/firebase-config.js';
import { doc, getDoc } from 'https://www.gstatic.com/firebasejs/12.12.0/firebase-firestore.js';
import { hostedManagementCall } from './hosted-management-client.js';

export async function trackedOfficerAction(data) {
  if (!auth.currentUser) throw new Error('Please sign in again.');
  const profile = (await getDoc(doc(db, 'users', auth.currentUser.uid))).data();
  if (profile?.role === 'admin') return null;
  if (profile?.role !== 'officer') throw new Error('An active officer account is required.');
  const input = { ...(data.input || {}) };
  if (input.registrationDeadline?.toMillis) input.registrationDeadlineMs = input.registrationDeadline.toMillis();
  delete input.registrationDeadline;
  delete input.createdAt;
  delete input.publishedAt;
  delete input.updatedAt;
  const request = { ...data, input, operationId: crypto.randomUUID() };
  try {
    return await hostedManagementCall('officerModuleAction', request);
  } catch (error) {
    if (error.code && error.code !== 'unavailable') throw error;
    return hostedManagementCall('officerModuleAction', request);
  }
}

export async function completeActivityFromCard(button, module) {
  const activity = module === 'programs' ? 'program' : 'event';
  const title = button.closest('.list-item')?.querySelector('.item-title')?.textContent?.trim();
  if (!window.confirm(`Mark ${title || 'this ' + activity} as complete? It will count as conducted in Reports & Analytics.`)) return;
  button.disabled = true;
  try {
    const result = await trackedOfficerAction({ module, action: 'complete', recordId: button.dataset.completeActivity });
    if (!result) throw new Error('Sign in with an authorized officer account to confirm completion.');
    button.textContent = 'Completed';
  } catch (error) {
    button.disabled = false;
    window.alert(error.message || 'Unable to confirm completion. Please try again.');
  }
}

export function activityHistoryHref(module, recordId) {
  return '../officer-tracklist/officer-tracklist.html?' + new URLSearchParams({ module, record: recordId });
}

export function activityAttributionText(attribution = {}) {
  const verbs = { created: 'Created by', published: 'Published by', updated: 'Updated by', completed: 'Completed by', removed: 'Removed by', restored: 'Restored by' };
  return Object.entries(verbs).flatMap(([key, label]) => {
    const actor = attribution[key];
    return actor?.name ? [label + ' ' + [actor.name, actor.position, actor.administration].filter(Boolean).join(' · ')] : [];
  }).join(' | ');
}

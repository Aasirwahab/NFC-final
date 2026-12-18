import { describe, expect, it } from 'vitest';
import {
  isSaved,
  mayWriteFailedDraft,
  mergeNoteProblems,
  resyncForEvent,
  saveFailureMessage,
} from '@/lib/capture/form-state';
import { ApiError, NetworkError, SAVE_OFFLINE_MESSAGE, SAVE_SLOW_MESSAGE } from '@/lib/http/client';

describe('isSaved', () => {
  it('is saved only while the form is exactly what was saved', () => {
    expect(isSaved(null, '{"a":1}')).toBe(false);
    expect(isSaved('{"a":1}', '{"a":1}')).toBe(true);
  });

  it('turns off again when anything changes after the save (a late scan or note)', () => {
    expect(isSaved('{"a":1}', '{"a":2}')).toBe(false);
  });

  it('comes back when the rep types it back to what was saved', () => {
    expect(isSaved('{"a":1}', '{"a":1}')).toBe(true);
  });
});

describe('saveFailureMessage', () => {
  it('tells the rep their notes are kept when there is no signal or the save is too slow', () => {
    expect(saveFailureMessage(new NetworkError(false))).toBe(SAVE_OFFLINE_MESSAGE);
    expect(saveFailureMessage(new NetworkError(false))).toBe(SAVE_OFFLINE_MESSAGE);
    expect(SAVE_OFFLINE_MESSAGE).toBe(
      "No signal. Your notes are kept on this phone. Tap Save again when you're back online.",
    );
  });

  it('says it is slow, not offline, when the save timed out', () => {
    expect(saveFailureMessage(new NetworkError(true))).toBe(SAVE_SLOW_MESSAGE);
    expect(SAVE_SLOW_MESSAGE).toBe(
      'This is taking too long. Your notes are kept on this phone. Try again in a moment.',
    );
  });

  it('keeps the server message for any other failure', () => {
    expect(saveFailureMessage(new ApiError(400, 'Enter a valid email address.'))).toBe(
      'Enter a valid email address.',
    );
    expect(saveFailureMessage('weird')).toBe('Could not save. Try again.');
  });
});

describe('resyncForEvent', () => {
  const newEvent = [
    { name: 'Clinics', problems: ['Enquiries lost after hours'] },
    { name: 'Trades', problems: ['No online quotes'] },
  ];

  it('drops areas and ticks that belong to the old event', () => {
    const r = resyncForEvent(
      ['Property developers'],
      ['Deals stall waiting on funding'],
      newEvent,
      [],
    );
    expect(r.selected).toEqual(['Clinics']);
    expect(r.problems).toEqual([]);
  });

  it('keeps areas and problems that exist in the new event', () => {
    const r = resyncForEvent(
      ['Trades', 'Old area'],
      ['No online quotes', 'Old problem'],
      newEvent,
      [],
    );
    expect(r.selected).toEqual(['Trades']);
    expect(r.problems).toEqual(['No online quotes']);
  });

  it('keeps a tick that the playbook fallback still offers when the event has no problems', () => {
    const r = resyncForEvent([], ['Slow replies', 'Gone'], [], ['Slow replies']);
    expect(r.selected).toEqual([]);
    expect(r.problems).toEqual(['Slow replies']);
  });
});

describe('mergeNoteProblems', () => {
  const visible = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];

  it('counts only the problems really added', () => {
    const r = mergeNoteProblems(['a'], ['a', 'b', 'not-a-chip'], visible);
    expect(r.problems).toEqual(['a', 'b']);
    expect(r.added).toBe(1);
  });

  it('reports none when everything was already ticked', () => {
    expect(mergeNoteProblems(['a', 'b'], ['a', 'b'], visible).added).toBe(0);
  });

  it('does not count picks that did not fit under the limit of five', () => {
    const r = mergeNoteProblems(['a', 'b', 'c', 'd'], ['e', 'f', 'g'], visible);
    expect(r.problems).toHaveLength(5);
    expect(r.added).toBe(1);
  });
});

import { saveStatus } from '@/lib/capture/form-state';

describe('saveStatus', () => {
  const idle = { saving: false, saved: false, offline: false };
  it('says Saving, then Saved, and offers Next card only once the server has confirmed', () => {
    expect(saveStatus({ ...idle, saving: true })).toEqual({ label: 'Saving…', canMoveOn: false });
    expect(saveStatus({ ...idle, saved: true })).toEqual({ label: 'Saved', canMoveOn: true });
  });
  it('offline: keeps the rep here, because the retry only runs on this screen', () => {
    expect(saveStatus({ ...idle, offline: true })).toEqual({
      label: 'Not saved yet. Stay on this screen: we will retry when you are back online.',
      canMoveOn: false,
    });
  });
  it('is quiet when nothing is pending', () => {
    expect(saveStatus(idle)).toEqual({ label: null, canMoveOn: false });
  });
});

describe('mayWriteFailedDraft', () => {
  it('never recreates a cleared draft while leaving the account or deleting a lead', () => {
    expect(mayWriteFailedDraft('same', 'same', null, null, true)).toBe(false);
  });
  it('writes the sent snapshot when nothing changed during the save', () => {
    expect(mayWriteFailedDraft('{"a":1}', '{"a":1}', 'd0', 'd0')).toBe(true);
    expect(mayWriteFailedDraft('{"a":1}', '{"a":1}', null, null)).toBe(true);
  });

  it('leaves a newer edit in this tab to the autosave', () => {
    expect(mayWriteFailedDraft('{"a":2}', '{"a":1}', 'd0', 'd0')).toBe(false);
  });

  it('never overwrites a draft another tab wrote while the save was in flight', () => {
    expect(mayWriteFailedDraft('{"a":1}', '{"a":1}', 'd1', 'd0')).toBe(false);
    expect(mayWriteFailedDraft('{"a":1}', '{"a":1}', 'd1', null)).toBe(false);
  });
});

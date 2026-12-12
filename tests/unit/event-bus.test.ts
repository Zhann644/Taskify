import { describe, expect, it } from 'vitest';
import { EventBus, matchesFilter } from '../../src/server/event-bus';
import type { ServerEvent } from '../../src/shared/types';
import { makeTask } from '../helpers';

describe('EventBus', () => {
  it('publishes events with monotonic seq and timestamps', () => {
    const bus = new EventBus(10);
    const task = makeTask();
    const created = bus.publish('task.created', { task }, task.id);
    const updated = bus.publish(
      'task.state_updated',
      { state: 'building', message: null, progress: 10, data: null, revision: 1, updatedAt: new Date().toISOString() },
      task.id,
    );

    expect(created.seq).toBe(1);
    expect(updated.seq).toBe(2);
    expect(created.type).toBe('task.created');
    expect(created.taskId).toBe(task.id);
    expect(bus.currentSeq).toBe(2);
    expect(Date.parse(created.at)).not.toBeNaN();
  });

  it('filters by task id and event type', () => {
    const bus = new EventBus(10);
    const a = bus.publish('task.created', { task: makeTask({ id: 't_aaa111' }) }, 't_aaa111');
    const b = bus.publish('task.removed', { id: 't_bbb222' }, 't_bbb222');

    expect(matchesFilter(a)).toBe(true);
    expect(matchesFilter(a, { taskId: 't_aaa111' })).toBe(true);
    expect(matchesFilter(a, { taskId: 't_bbb222' })).toBe(false);
    expect(matchesFilter(b, { types: new Set(['task.removed']) })).toBe(true);
    expect(matchesFilter(b, { types: new Set(['task.created']) })).toBe(false);
  });

  it('replays buffered events to fresh subscribers and after a seq', () => {
    const bus = new EventBus(10);
    const task = makeTask();
    bus.publish('task.created', { task }, task.id);
    bus.publish('task.started', { task }, task.id);
    bus.publish('task.exited', { status: 'exited', exitCode: 0, signal: null, endedAt: new Date().toISOString() }, task.id);

    expect(bus.replayAfter(0).events).toHaveLength(3);
    expect(bus.replayAfter(2).events.map((event) => event.seq)).toEqual([3]);
    expect(bus.replayAfter(3).events).toHaveLength(0);
    expect(bus.replayAfter(99).reset).toBe(true);
  });

  it('reports a reset when the requested seq fell out of the ring', () => {
    const bus = new EventBus(2);
    const task = makeTask();
    for (let i = 0; i < 4; i += 1) {
      bus.publish('task.state_updated', {
        state: `s${i}`,
        message: null,
        progress: i,
        data: null,
        revision: i,
        updatedAt: new Date().toISOString(),
      }, task.id);
    }

    expect(bus.bufferedCount).toBe(2);
    expect(bus.replayAfter(1).reset).toBe(true);
    expect(bus.replayAfter(2).reset).toBe(false);
    expect(bus.replayAfter(2).events.map((event) => event.seq)).toEqual([3, 4]);
  });

  it('notifies subscribers and supports unsubscribe', () => {
    const bus = new EventBus(10);
    const seen: ServerEvent[] = [];
    const unsubscribe = bus.subscribe((event) => seen.push(event));
    bus.publish('server.ready', { version: '0.0.0', instanceId: bus.instanceId });
    unsubscribe();
    bus.publish('server.stopping', { instanceId: bus.instanceId });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.type).toBe('server.ready');
  });

  it('does not let a throwing subscriber break publishing', () => {
    const bus = new EventBus(10);
    bus.subscribe(() => {
      throw new Error('boom');
    });

    expect(() => bus.publish('server.ready', { version: '0.0.0', instanceId: bus.instanceId })).not.toThrow();
  });
});

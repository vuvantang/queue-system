import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleCreateTicket } from './ticket-create.js';

function setup(opts: { queueThrows?: boolean } = {}) {
  const calls = { create: [] as number[], events: [] as Array<[string, string, any]> };
  const ticket = { id: 1, area_id: 7, ticket_number: 'A001' };
  const deps = {
    createTicket: (id: number) => {
      calls.create.push(id);
      if (id === 999) throw new Error('Loại dịch vụ không tồn tại');
      return ticket;
    },
    getQueueStatus: () => {
      if (opts.queueThrows) throw new Error('boom');
      return { waiting_count: 4 };
    },
    broadcast: (room: string, event: string, payload: unknown) => calls.events.push([room, event, payload]),
  };
  return { calls, deps, ticket };
}

test('invalid print_station → 400, no ticket created', () => {
  for (const ps of ['a b', 5]) {
    const { calls, deps } = setup();
    const r = handleCreateTicket({ service_type_id: 1, print_station: ps }, deps);
    assert.equal(r.status, 400);
    assert.deepEqual(r.body, { error: 'Mã trạm in không hợp lệ' });
    assert.equal(calls.create.length, 0);
    assert.equal(calls.events.length, 0);
  }
});

test('valid print_station → 201, created then print broadcast', () => {
  const { calls, deps, ticket } = setup();
  const r = handleCreateTicket({ service_type_id: '1', print_station: 'PC-1' }, deps);
  assert.equal(r.status, 201);
  assert.equal(r.body, ticket);
  assert.deepEqual(calls.events, [
    ['area:7', 'ticket:created', { ticket }],
    ['area:7', 'ticket:print', { ticket, print_station: 'pc-1', waiting_count: 4 }],
  ]);
});

test('no print_station → 201, no ticket:print', () => {
  const { calls, deps } = setup();
  const r = handleCreateTicket({ service_type_id: 1 }, deps);
  assert.equal(r.status, 201);
  assert.deepEqual(calls.events.map((e) => e[1]), ['ticket:created']);
});

test('invalid service_type_id → 400', () => {
  for (const v of [undefined, 0, 'x', -1]) {
    const { calls, deps } = setup();
    const r = handleCreateTicket({ service_type_id: v }, deps);
    assert.equal(r.status, 400);
    assert.deepEqual(r.body, { error: 'Thiếu loại dịch vụ' });
    assert.equal(calls.create.length, 0);
  }
});

test('createTicket error → 400 with message', () => {
  const { deps } = setup();
  const r = handleCreateTicket({ service_type_id: 999 }, deps);
  assert.equal(r.status, 400);
  assert.deepEqual(r.body, { error: 'Loại dịch vụ không tồn tại' });
});

test('waiting_count failure after creation still returns 201', () => {
  const { calls, deps, ticket } = setup({ queueThrows: true });
  const orig = console.error;
  console.error = () => {};
  try {
    const r = handleCreateTicket({ service_type_id: 1, print_station: 'pc-1' }, deps);
    assert.equal(r.status, 201);
    assert.equal(r.body, ticket);
    assert.deepEqual(calls.events.map((e) => e[1]), ['ticket:created']);
  } finally {
    console.error = orig;
  }
});

test('createTicket error with status (queue full) → that status', () => {
  const { deps } = setup();
  deps.createTicket = () => { throw Object.assign(new Error('Hàng chờ đã đầy'), { status: 429 }); };
  const r = handleCreateTicket({ service_type_id: 1 }, deps);
  assert.equal(r.status, 429);
  assert.deepEqual(r.body, { error: 'Hàng chờ đã đầy' });
});

test('relay throttled for the station → ticket still created, no ticket:print', () => {
  const { calls, deps } = setup();
  const seen: Array<[number, string]> = [];
  const r = handleCreateTicket({ service_type_id: 1, print_station: 'PC-1' }, {
    ...deps,
    allowRelay: (areaId, station) => { seen.push([areaId, station]); return false; },
  });
  assert.equal(r.status, 201);
  assert.deepEqual(seen, [[7, 'pc-1']]);
  assert.deepEqual(calls.events.map((e) => e[1]), ['ticket:created']);
});

'use strict';

// #95: STA carries the current tamper and fault, T / FM / A only memories.
// #88: a press shorter than the panel's update tick arrives as STA "R".

const test = require('node:test');
const assert = require('node:assert/strict');

const { StatusUpdater } = require('../dist/websocket-client/status-updater.js');
const { parseZoneData } = require('../dist/websocket-client/device-parsers.js');
const { PRESS_HOLD_MS } = require('../dist/websocket-client/zone-press-detector.js');

const REST = { STA: 'R', BYP: 'NO', T: 'N', A: 'N', FM: 'F' };

function setup(category = 'PMC') {
    const zone = parseZoneData({ ID: '4', DES: 'Zone Four', CAT: category });
    const emitted = [];
    const warnings = [];
    const updater = new StatusUpdater({
        state: { devices: new Map([[zone.id, zone]]), pendingZoneStatuses: new Map() },
        log: { info() {}, debug() {}, error() {}, warn: (line) => warnings.push(line) },
        logLevel: 1,
        emitDeviceStatusUpdate: (device) => emitted.push(device.status.open),
    });
    const send = (fields, live = true) => updater.updateZoneStatuses([{ ID: '4', ...REST, ...fields }], live);
    send({}, false);
    emitted.length = 0;
    return { zone, emitted, warnings, send };
}

test('#95: STA T is a tamper now, FM and E a fault now; the next state clears them', () => {
    const { zone, warnings, send } = setup();
    send({ STA: 'A' });
    send({ STA: 'T' });
    assert.equal(zone.status.tampered, true);
    assert.equal(zone.status.open, true, 'a tampered zone keeps its last open state');
    for (const sta of ['FM', 'E']) {
        send({ STA: sta });
        assert.equal(zone.status.fault, true, sta);
        assert.equal(zone.status.tampered, false, sta);
    }
    send({ STA: 'R' });
    assert.deepEqual([zone.status.tampered, zone.status.fault, zone.status.open], [false, false, false]);
    assert.equal(warnings.length, 2, 'one line for the tamper, one for the fault');
    assert.ok(warnings.every((line) => line.includes('Zone Four')));
});

test('#95: T, FM and A are memories and never the current state', () => {
    const { zone, warnings, send } = setup();
    send({ T: 'M', FM: 'T', A: 'M' });
    const { tampered, fault, armed, tamperMemory, faultMemory, alarmMemory } = zone.status;
    assert.deepEqual({ tampered, fault, armed }, { tampered: false, fault: false, armed: false });
    assert.deepEqual({ tamperMemory, faultMemory, alarmMemory }, { tamperMemory: true, faultMemory: true, alarmMemory: true });
    assert.deepEqual(warnings, []);

    send({ STA: 'A', A: 'C' });
    assert.equal(zone.status.alarmMemory, false, 'the cycle is still running');
    send({ STA: 'R', A: 'C' });
    assert.equal(zone.status.alarmMemory, true, 'a cycle on a zone at rest is a memory');
});

test('#88: an R entry with no visible change on a command zone is a press, held and then released', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { emitted, send } = setup('CMD');
    send({});
    assert.deepEqual(emitted, [true]);
    t.mock.timers.tick(PRESS_HOLD_MS - 1);
    assert.deepEqual(emitted, [true]);
    t.mock.timers.tick(1);
    assert.deepEqual(emitted, [true, false]);
    send({});
    assert.deepEqual(emitted, [true, false, true], 'the next press counts too');
});

test('#88: a press the panel does show is not doubled by its release', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { emitted, send } = setup('CMD');
    send({ STA: 'A' });
    send({ STA: 'R' });
    t.mock.timers.tick(PRESS_HOLD_MS * 2);
    assert.deepEqual(emitted, [true, false]);
});

test('#88: a new state from the panel replaces a pending release', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { zone, send } = setup('CMD');
    send({});
    send({ STA: 'A' });
    t.mock.timers.tick(PRESS_HOLD_MS * 2);
    assert.equal(zone.status.open, true, 'the button is really held');
});

test('#88: no press from another zone type, another changed field, a read or the first entry', () => {
    const contact = setup('PMC');
    contact.send({});
    assert.ok(!contact.emitted.includes(true), 'a contact zone');

    const button = setup('CMD');
    button.send({ BYP: 'MAN_M' });
    button.send({ BYP: 'NO' });
    button.send({ BYP: 'NO', A: 'M' });
    button.send({ A: 'M' }, false);
    assert.ok(!button.emitted.includes(true), 'bypass, memory and registration entries');
});

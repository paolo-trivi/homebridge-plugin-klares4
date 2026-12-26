'use strict';

// exposePanelStatus: read-only contact sensors for the state of the panel
// itself, read from the STATUS_SYSTEM entries the plugin already receives.
// A field that is absent or unreadable is "no change", never "all clear".

process.env.KLARES4_MATTER_STATE_BOOTSTRAP_MS = '0';
process.env.KLARES4_MATTER_REGISTER_TIMEOUT_MS = '500';
process.env.KLARES4_MATTER_REGISTER_POLL_MS = '5';
process.env.KLARES4_MATTER_REGISTER_POLL_MAX_MS = '10';
process.env.KLARES4_MATTER_UNREGISTER_SETTLE_MS = '0';

const test = require('node:test');
const assert = require('node:assert/strict');
const hap = require('@homebridge/hap-nodejs');

const { PanelStatusUpdater } = require('../dist/websocket-client/panel-status-updater.js');
const { PANEL_STATUS_SENSOR_IDS, ROOM_MAPPING_DEVICE_ID_PATTERN } = require('../dist/device-id.js');
const { createDeviceStatePayload } = require('../dist/mqtt/state-payload-mapper.js');
const { DiscoveryService } = require('../dist/platform/discovery-service.js');
const { KseniaWebSocketClient } = require('../dist/websocket-client/index.js');
const { startMockPanel, recordingLog } = require('./fixtures/lares4-mock-panel.js');
const { createPlatform, PlatformAccessory } = require('./fixtures/platform-session-harness.js');
const { makeHbMatterApi, deviceTypes } = require('./fixtures/hb-matter-api.js');
const { waitFor } = require('./fixtures/wait-for.js');
const configSchema = require('../config.schema.json').schema.properties;

const QUIET = {
    ID: '1', INFO: [], TAMPER: [], TAMPER_MEM: [], ALARM: [], ALARM_MEM: [], FAULT: [], FAULT_MEM: [],
    ARM: { D: 'Mode name', S: 'D' }, TEMP: { IN: '+20.0', OUT: '+10.0' },
};
const TEMPERATURES = ['sensor_system_temp_in', 'sensor_system_temp_out'];

function harness() {
    const devices = new Map();
    const discovered = [];
    const updates = [];
    const log = recordingLog();
    const updater = new PanelStatusUpdater({
        state: { devices },
        log,
        emitDeviceDiscovered: (device) => discovered.push(device.id),
        emitDeviceStatusUpdate: (device) => updates.push(device.id),
    });
    const feed = (entry) => {
        updates.length = 0;
        updater.updatePanelStatus([entry]);
        return [...updates];
    };
    const short = (id) => id.replace('sensor_system_', '');
    const values = () => Object.fromEntries([...devices.values()].map((d) => [short(d.id), d.status.value]));
    const codes = (name) => devices.get(`sensor_system_${name}`).status.codes;
    return { updater, devices, discovered, log, feed, values, codes };
}

const ALL_OFF = { armed: 0, alarm: 0, tamper: 0, fault: 0, mains: 0, battery: 0, connection: 0 };

test('a quiet, disarmed panel gives the seven sensors, all closed', () => {
    const h = harness();
    h.feed(QUIET);
    assert.deepEqual(h.discovered.sort(), [...PANEL_STATUS_SENSOR_IDS].sort());
    assert.deepEqual(h.values(), ALL_OFF);
    assert.deepEqual(h.codes('armed'), ['D']);
    for (const device of h.devices.values()) {
        assert.equal(device.type, 'sensor');
        assert.equal(device.status.sensorType, 'contact');
    }
});

test('any arming code other than D is armed, and the raw code is kept', () => {
    for (const code of ['P', 'X']) {
        const h = harness();
        h.feed({ ...QUIET, ARM: { D: 'Mode name', S: code } });
        assert.deepEqual(h.values(), { ...ALL_OFF, armed: 1 });
        assert.deepEqual(h.codes('armed'), [code]);
        assert.equal(JSON.stringify([...h.devices.values()]).includes('Mode name'), false, 'the mode name is never published');
    }
});

test('each fault code turns on the general fault and only its own sensor', () => {
    const own = {
        PS_MISS: 'mains', LOW_BATT: 'battery', BAD_BATT: 'battery', PS_FAULT: 'battery',
        LAN_ETH: 'connection', REM_ETH: 'connection', MOBILE: 'connection', FUSE: undefined, NEVER_SEEN: undefined,
    };
    for (const [code, sensor] of Object.entries(own)) {
        const h = harness();
        h.feed({ ...QUIET, FAULT: [code] });
        assert.deepEqual(h.values(), { ...ALL_OFF, fault: 1, ...(sensor ? { [sensor]: 1 } : {}) }, code);
        assert.deepEqual(h.codes('fault'), [code]);
    }
});

test('alarm and tamper follow the active lists; the *_MEM lists are ignored', () => {
    const h = harness();
    h.feed({ ...QUIET, ALARM_MEM: ['ZONE'], TAMPER_MEM: ['PANEL'], FAULT_MEM: ['PS_MISS'] });
    assert.deepEqual(h.values(), ALL_OFF);
    h.feed({ ...QUIET, ALARM: ['ZONE'], TAMPER: ['PANEL'] });
    assert.deepEqual(h.values(), { ...ALL_OFF, alarm: 1, tamper: 1 });
    h.feed(QUIET);
    assert.deepEqual(h.values(), ALL_OFF);
});

test('a partial entry changes only what it carries', () => {
    const h = harness();
    h.feed({ ...QUIET, FAULT: ['PS_MISS'], ALARM: ['ZONE'] });
    assert.deepEqual(h.feed({ ID: '1', INFO: [], ARM: { D: 'Mode name', S: 'P' } }), ['sensor_system_armed']);
    assert.deepEqual(h.values(), { ...ALL_OFF, armed: 1, alarm: 1, fault: 1, mains: 1 });
    assert.deepEqual(h.feed({ ID: '1', TEMP: { IN: '+21.0' } }), []);
});

test('a sensor whose field never arrived does not exist: no assumed state', () => {
    const h = harness();
    h.feed({ ID: '1', FAULT: [] });
    assert.deepEqual(h.values(), { fault: 0, mains: 0, battery: 0, connection: 0 });
});

test('unreadable fields change nothing, throw nothing and do not stop the others', () => {
    const bad = [null, 'PS_MISS', 5, {}, [null], [1, {}], ['']];
    for (const value of bad) {
        const h = harness();
        h.feed({ ...QUIET, FAULT: ['PS_MISS'], ALARM: ['ZONE'] });
        h.feed({ ...QUIET, FAULT: value, ALARM: value, ARM: { S: 'P' } });
        assert.deepEqual(h.values(), { ...ALL_OFF, armed: 1, alarm: 1, fault: 1, mains: 1 }, JSON.stringify(value));
    }
    for (const arm of [null, 'D', [], {}, { S: '' }, { S: 1 }, { D: 'Mode name' }]) {
        const h = harness();
        h.feed({ ...QUIET, ARM: { S: 'P' } });
        h.feed({ ...QUIET, ARM: arm });
        assert.equal(h.values().armed, 1, JSON.stringify(arm));
    }
    const h = harness();
    h.feed({ ...QUIET, FAULT: [null, 'PS_MISS', 7] });
    assert.deepEqual(h.codes('fault'), ['PS_MISS'], 'non-text entries are dropped');
    assert.equal(h.log.lines.length, 0);
});

test('an update is emitted only when the value or the set of codes changes', () => {
    const h = harness();
    h.feed({ ...QUIET, FAULT: ['PS_MISS', 'FUSE'] });
    assert.deepEqual(h.feed({ ...QUIET, FAULT: ['PS_MISS', 'FUSE'] }), []);
    assert.deepEqual(h.feed({ ...QUIET, FAULT: ['FUSE', 'PS_MISS', 'FUSE'] }), [], 'order and duplicates do not count');
    assert.deepEqual(h.feed({ ...QUIET, FAULT: ['PS_MISS'] }), ['sensor_system_fault'], 'mains did not change');
});

test('a new sync announces every sensor again, even unchanged', () => {
    const h = harness();
    h.feed(QUIET);
    h.discovered.length = 0;
    assert.deepEqual(h.feed(QUIET), []);
    h.updater.startSync();
    assert.equal(h.feed(QUIET).length, 7);
    assert.equal(h.discovered.length, 7);
});

test('MQTT: codes is the last field of the panel status payload and absent from other sensors', () => {
    const h = harness();
    h.feed({ ...QUIET, FAULT: ['PS_MISS'] });
    const payload = createDeviceStatePayload(h.devices.get('sensor_system_mains'));
    assert.deepEqual(Object.keys(payload), ['id', 'name', 'type', 'timestamp', 'sensorType', 'value', 'unit', 'codes']);
    assert.equal(payload.value, 1);
    assert.deepEqual(payload.codes, ['PS_MISS']);
    const temperature = { id: 'sensor_temp_1', type: 'sensor', name: 'x', status: { sensorType: 'temperature', value: 1, unit: 'C' } };
    assert.equal('codes' in createDeviceStatePayload(temperature), false);
});

test('exclusions, custom names and rooms accept the new IDs, and only those', () => {
    const device = (id) => ({ id, type: 'sensor', name: 'x', description: '', status: { sensorType: 'contact', value: 0 } });
    const log = recordingLog();
    const discovery = new DiscoveryService({
        excludeSensors: ['sensor_system_armed'],
        customNames: [{ deviceId: 'sensor_system_mains', name: 'Mains Missing' }],
    }, log);
    assert.equal(discovery.isDeviceExcluded(device('sensor_system_armed')), true);
    assert.equal(discovery.isDeviceExcluded(device('sensor_system_mains')), false);
    assert.equal(discovery.getCustomName(device('sensor_system_mains')), 'Mains Missing');
    assert.equal(log.lines.length, 0);

    const patterns = [
        ROOM_MAPPING_DEVICE_ID_PATTERN, configSchema.excludeSensors.items.pattern,
        configSchema.customNames.items.properties.deviceId.pattern, configSchema.matterOverrides.items.properties.deviceId.pattern,
    ].map((source) => new RegExp(source));
    for (const pattern of patterns) {
        for (const id of [...PANEL_STATUS_SENSOR_IDS, ...TEMPERATURES]) assert.match(id, pattern);
        for (const id of ['sensor_system_', 'sensor_system_other', 'sensor_system_armed_2']) assert.doesNotMatch(id, pattern);
    }
});

test('the option is a real boolean, off by default, in the schema and in the client', () => {
    assert.equal(configSchema.exposePanelStatus.type, 'boolean');
    assert.equal(configSchema.exposePanelStatus.default, false);
    const client = (options) => new KseniaWebSocketClient('127.0.0.1', 1, false, 'hb', '0000', recordingLog(), options);
    for (const value of [undefined, false, 'true', 1]) {
        assert.equal(client({ exposePanelStatus: value }).isHiddenByExposurePolicy('sensor_system_armed'), true);
    }
    assert.equal(client({ exposePanelStatus: true }).isHiddenByExposurePolicy('sensor_system_armed'), false);
    assert.equal(client({}).isHiddenByExposurePolicy('sensor_system_temp_in'), false, 'the temperatures are never hidden');
});

// ---------------------------------------------------------------------------
// Through the real platform, against the mock panel.
// ---------------------------------------------------------------------------

const syncs = (log) => log.lines.filter((line) => /Initial synchronization completed/.test(line)).length;

async function boot(t, { config, cached = [], matter, matterCached = [], data = { STATUS_SYSTEM: [QUIET] } } = {}) {
    const panel = await startMockPanel({ data });
    t.after(() => panel.close());
    const { platform, api, log } = createPlatform(t, { port: panel.port, config, matter: matter?.api.matter });
    for (const device of cached) {
        const accessory = new PlatformAccessory(device.name, hap.uuid.generate(device.id));
        accessory.context.device = device;
        platform.configureAccessory(accessory);
    }
    for (const device of matterCached) {
        platform.configureMatterAccessory({ UUID: device.id, displayName: device.name, deviceType: deviceTypes.ContactSensor, context: { device } });
    }
    api.emit('didFinishLaunching');
    await waitFor(() => syncs(log) === 1);
    return { panel, platform, api, log };
}

const contactState = (platform, id) => platform.accessories.get(hap.uuid.generate(id))
    .getService(hap.Service.ContactSensor).getCharacteristic(hap.Characteristic.ContactSensorState).value;

test('option off: no new device, and the panel temperatures work as before', async (t) => {
    const { platform, api, panel } = await boot(t);
    const ids = platform.wsClient.getAllDevices().map((device) => device.id);
    assert.deepEqual(ids.filter((id) => id.startsWith('sensor_system_')).sort(), TEMPERATURES);
    assert.deepEqual(api.registered.filter((id) => PANEL_STATUS_SENSOR_IDS.includes(id)), []);
    panel.realtime({ STATUS_SYSTEM: [{ ID: '1', TEMP: { IN: '+23.5' } }] });
    await waitFor(() => platform.wsClient.getAllDevices().find((d) => d.id === 'sensor_system_temp_in').status.value === 23.5);
});

test('option on: HomeKit and Matter get the sensors and follow realtime; nothing new is sent to the panel', async (t) => {
    const matter = makeHbMatterApi();
    const { platform, api, panel } = await boot(t, { config: { exposePanelStatus: true }, matter });
    for (const id of PANEL_STATUS_SENSOR_IDS) assert.ok(api.registered.includes(id), id);
    await waitFor(() => PANEL_STATUS_SENSOR_IDS.every((id) => matter.endpoints.has(id)));
    assert.equal(contactState(platform, 'sensor_system_mains'), 0);

    panel.realtime({ STATUS_SYSTEM: [{ ID: '1', FAULT: ['PS_MISS'] }] });
    await waitFor(() => contactState(platform, 'sensor_system_mains') === 1);
    assert.equal(contactState(platform, 'sensor_system_fault'), 1);
    assert.equal(contactState(platform, 'sensor_system_armed'), 0);
    await waitFor(() => matter.endpoints.get('sensor_system_mains').clusters.booleanState.stateValue === false);

    const sent = new Set(panel.received.map((m) => m.CMD));
    assert.deepEqual([...sent].sort(), ['LOGIN', 'READ', 'REALTIME']);
    const types = panel.received.find((m) => m.CMD === 'REALTIME').PAYLOAD.TYPES;
    assert.deepEqual(types, ['STATUS_ZONES', 'STATUS_OUTPUTS', 'STATUS_BUS_HA_SENSORS', 'STATUS_SYSTEM', 'STATUS_TEMPERATURES', 'SCENARIOS']);
});

test('a change that happened while disconnected is picked up at the next sync, and nothing goes missing', async (t) => {
    const { platform, api, panel, log } = await boot(t, { config: { exposePanelStatus: true } });
    panel.data.STATUS_SYSTEM = [{ ...QUIET, ARM: { D: 'Mode name', S: 'P' } }];
    for (let i = 2; i <= 4; i += 1) {
        panel.dropConnections();
        await waitFor(() => syncs(log) === i);
    }
    assert.equal(contactState(platform, 'sensor_system_armed'), 1);
    assert.deepEqual(api.unregistered, []);
    assert.equal(log.lines.some((line) => /absent for/.test(line)), false);
});

test('option turned off after use: cached accessories go away, the temperature probes stay', async (t) => {
    const cachedArmed = { id: 'sensor_system_armed', type: 'sensor', name: 'Armed', description: '', status: { sensorType: 'contact', value: 0, codes: ['D'] } };
    const cachedProbe = { id: 'sensor_system_temp_out', type: 'sensor', name: 'Outdoor probe', description: '', status: { sensorType: 'temperature', value: 9, unit: 'C' } };
    const matter = makeHbMatterApi({
        restored: [{ UUID: 'sensor_system_armed', displayName: 'Armed', deviceType: deviceTypes.ContactSensor, clusters: { booleanState: { stateValue: true } } }],
    });
    const { api, panel, log } = await boot(t, { cached: [cachedArmed, cachedProbe], matter, matterCached: [cachedArmed] });
    await waitFor(() => api.unregistered.includes('sensor_system_armed'));
    await waitFor(() => log.lines.some((line) => /Missing candidate: Armed .* 1\/3/.test(line)));
    for (let i = 2; i <= 3; i += 1) {
        panel.dropConnections();
        await waitFor(() => log.lines.filter((line) => /\[Matter\] cycle #/.test(line)).length >= i);
    }
    await waitFor(() => matter.unregisterCalls.includes('sensor_system_armed'));
    assert.equal(api.unregistered.includes('sensor_system_temp_out'), false);
});

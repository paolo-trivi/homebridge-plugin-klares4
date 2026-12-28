'use strict';

// exposePanelDetails: partitions, kind of arming, memories, SIM, cloud, and
// voltages (MQTT only). Read-only; a refused read or registration costs nothing.

process.env.KLARES4_MATTER_STATE_BOOTSTRAP_MS = '0';
process.env.KLARES4_MATTER_REGISTER_TIMEOUT_MS = '500';
process.env.KLARES4_MATTER_REGISTER_POLL_MS = '5';
process.env.KLARES4_MATTER_REGISTER_POLL_MAX_MS = '10';

const test = require('node:test');
const assert = require('node:assert/strict');

const { PanelDetailsUpdater } = require('../dist/websocket-client/panel-details-updater.js');
const { PANEL_DETAIL_SENSOR_IDS, ROOM_MAPPING_DEVICE_ID_PATTERN } = require('../dist/device-id.js');
const { captureRawMessage } = require('../dist/debug-capture/raw-message-capture.js');
const { DiscoveryService } = require('../dist/platform/discovery-service.js');
const { KseniaWebSocketClient } = require('../dist/websocket-client/index.js');
const { startMockPanel, recordingLog } = require('./fixtures/lares4-mock-panel.js');
const { startFakeBroker } = require('./fixtures/fake-mqtt-broker.js');
const { createPlatform } = require('./fixtures/platform-session-harness.js');
const { makeHbMatterApi } = require('./fixtures/hb-matter-api.js');
const { waitFor } = require('./fixtures/wait-for.js');
const configSchema = require('../config.schema.json').schema.properties;

const SYSTEM = {
    ID: '1', TAMPER: [], TAMPER_MEM: [], ALARM: [], ALARM_MEM: [], FAULT: [], FAULT_MEM: [],
    ARM: { D: 'Mode name', S: 'D' }, TEMP: { IN: '+20.0', OUT: '+10.0' },
};
const DATA = {
    STATUS_SYSTEM: [SYSTEM],
    PARTITIONS: [{ ID: '1', DES: 'Ground floor', TIN: '30', TOUT: '30' }],
    STATUS_PARTITIONS: [{ ID: '1', ARM: 'D', T: '0', AST: 'OK', TST: 'OK' }, { ID: '2', ARM: 'D', T: '0', AST: 'OK', TST: 'OK' }],
    STATUS_CONNECTION: [{ ID: '1', INET: 'ETH', ETH: { LINK: 'OK' }, CLOUD: { STATE: 'OPERATIVE' } }],
    STATUS_UPDATE: [{ ID: '1', STATUS: 'IDLE', AVAILABLE_VERS: { PANEL: '2.10.5' } }],
    STATUS_PANEL: [{ ID: '1', M: '14.0', B: '13.5', I: { P: '0.10' }, INFO: [] }],
    STATUS_FAULTS: [{ PS_MISS: [], LOST_BUS: [{ TYPE: 'BUS_IOS', DES: 'Garage module', STA: 'F' }, { TYPE: 'BUS_IOS', DES: 'Old module', STA: 'M' }] }],
};

function harness() {
    const devices = new Map();
    const updates = [];
    const reads = [];
    const log = recordingLog();
    const state = { devices, panelFirmware: '2.8.25' };
    const updater = new PanelDetailsUpdater({
        state, log,
        emitDeviceDiscovered: () => undefined,
        emitDeviceStatusUpdate: (device) => updates.push(device.id),
        requestRead: (type) => reads.push(type),
    });
    const value = (name) => devices.get(`sensor_system_${name}`)?.status.value;
    return { updater, state, devices, updates, reads, log, value };
}

test('full and partial arming are told apart; an unknown code changes nothing', () => {
    const h = harness();
    const arm = (S) => { h.updater.update({ STATUS_SYSTEM: [{ ID: '1', ARM: { S } }] }); return [h.value('armed_total'), h.value('armed_partial')]; };
    assert.deepEqual(arm('X'), [undefined, undefined]);
    assert.deepEqual(arm('D'), [0, 0]);
    for (const code of ['T', 'T_IN', 'T_OUT']) assert.deepEqual(arm(code), [1, 0], code);
    for (const code of ['P', 'P_IN', 'P_OUT', 'X']) assert.deepEqual(arm(code), [0, 1], code);
});

test('memories and SIM follow their own lists; a missing field changes nothing', () => {
    const h = harness();
    h.updater.update({ STATUS_SYSTEM: [{ ...SYSTEM, ALARM_MEM: ['ZONE'], FAULT_MEM: ['PS_MISS'], FAULT: ['SIM_CRE'] }] });
    h.updater.update({ STATUS_SYSTEM: [{ ID: '1', TEMP: { IN: '+21.0' } }] });
    assert.deepEqual(['alarm_memory', 'tamper_memory', 'fault_memory', 'sim'].map(h.value), [1, 0, 1, 1]);
});

test('partitions: name from the panel, every arming state, alarm but not its memory', () => {
    const h = harness();
    h.updater.handleRead({ PARTITIONS: DATA.PARTITIONS });
    const state = (ARM, AST) => {
        h.updater.update({ STATUS_PARTITIONS: [{ ID: '1', ARM, AST }] });
        return [h.value('partition_1_armed'), h.value('partition_1_alarm')];
    };
    assert.deepEqual(state('D', 'OK'), [0, 0]);
    for (const code of ['IA', 'DA', 'IT', 'OT']) assert.deepEqual(state(code, 'AL'), [1, 1], code);
    assert.deepEqual(state('NEW', 'AM'), [1, 0]);
    assert.deepEqual(state(undefined, 'NEW'), [1, 0]);
    assert.equal(h.devices.get('sensor_system_partition_1_armed').name, 'Ground floor Inserita');
    h.updater.update({ STATUS_PARTITIONS: [{ ID: '2', ARM: 'D' }, { ID: '../x', ARM: 'D' }, null] });
    assert.equal(h.devices.get('sensor_system_partition_2_armed').name, 'Partizione 2 Inserita');
    assert.deepEqual([...h.devices.keys()].filter((id) => id.includes('partition')).length, 3);
});

test('cloud: anything but OPERATIVE is a problem, NA or nothing is not a state', () => {
    const h = harness();
    const cloud = (CLOUD) => { h.updater.update({ STATUS_CONNECTION: [{ ID: '1', CLOUD }] }); return h.value('cloud'); };
    assert.equal(cloud({ STATE: 'NA' }), undefined);
    assert.equal(cloud({ STATE: 'OPERATIVE' }), 0);
    assert.equal(cloud({ STATE: 'ERROR' }), 1);
    assert.equal(cloud(undefined), 1);
});

test('delay: on while the system or any partition runs an entry or exit time', () => {
    const h = harness();
    const feed = (S, one, two) => {
        h.updater.update({
            ...(S ? { STATUS_SYSTEM: [{ ID: '1', ARM: { S } }] } : {}),
            STATUS_PARTITIONS: [...(one ? [{ ID: '1', ARM: one }] : []), ...(two ? [{ ID: '2', ARM: two }] : [])],
        });
        return h.value('delay');
    };
    assert.equal(feed(), undefined);
    assert.equal(feed('D', 'D', 'D'), 0);
    assert.equal(feed('T_OUT'), 1);
    assert.equal(feed(undefined, 'OT', 'IA'), 1);
    assert.equal(feed('T'), 1, 'a partition is still in its exit time');
    assert.deepEqual(h.devices.get('sensor_system_delay').status.codes, ['OT']);
    assert.equal(feed(undefined, 'IA'), 0);
    assert.equal(feed(undefined, undefined, 'IT'), 1);
    h.updater.startSync();
    assert.equal(feed('D', 'D'), 0, 'a new login forgets the old codes');
});

test('bypass: one sensor for all the zones, with their IDs; an update without BYP changes nothing', () => {
    const h = harness();
    const feed = (...zones) => { h.updater.update({ STATUS_ZONES: zones }); return h.value('bypass'); };
    assert.equal(feed({ ID: '1', STA: 'R' }), undefined);
    assert.equal(feed({ ID: '1', BYP: 'NO' }, { ID: '2', BYP: 'NO' }, null), 0);
    assert.equal(feed({ ID: '12', BYP: 'MAN_I' }, { ID: '2', BYP: 'MAN_M' }), 1);
    assert.deepEqual(h.devices.get('sensor_system_bypass').status.codes, ['2', '12']);
    assert.equal(feed({ ID: '2', BYP: 'NO' }), 1);
    assert.equal(feed({ ID: '12', STA: 'A' }), 1);
    assert.equal(feed({ ID: '12', BYP: 'NO' }), 0);
});

test('network: on when the panel leaves the home network; a partial entry keeps the other field', () => {
    const h = harness();
    const feed = (entry) => { h.updater.update({ STATUS_CONNECTION: [{ ID: '1', ...entry }] }); return h.value('network'); };
    assert.equal(feed({ MOBILE: { SIGNAL: '20' } }), undefined);
    assert.equal(feed({ INET: 'ETH', ETH: { LINK: 'OK' } }), 0);
    assert.equal(feed({ INET: 'MOBILE' }), 1);
    assert.equal(feed({ ETH: { LINK: 'NO' } }), 1);
    assert.equal(feed({ INET: 'ETH' }), 1);
    assert.deepEqual(h.devices.get('sensor_system_network').status.codes, ['LINK_NO']);
    assert.equal(feed({ ETH: { LINK: 'OK' } }), 0);
});

test('update: compared by number with the installed firmware; an unreadable version changes nothing', () => {
    const h = harness();
    const feed = (PANEL, installed) => {
        h.state.panelFirmware = installed;
        h.updater.update({ STATUS_UPDATE: [{ ID: '1', AVAILABLE_VERS: { PANEL } }] });
        return h.value('update');
    };
    assert.equal(feed('2.10.5', undefined), undefined);
    assert.equal(feed('', '2.8.25'), undefined);
    assert.equal(feed('2.10.5', '2.8.25'), 1);
    assert.equal(feed('NA', '2.10.5'), 1);
    assert.equal(feed('2.10.5', '2.10.5'), 0);
    assert.equal(feed('2.9.9', '2.10.5'), 0);
    assert.equal(feed('2.10.5.1', '2.10.5'), 1);
});

test('voltages: a tenth of a volt is noise, a partial entry keeps the other voltage', () => {
    const h = harness();
    const feed = (entry) => { h.updates.length = 0; h.updater.update({ STATUS_PANEL: [{ ID: '1', ...entry }] }); return [...h.updates]; };
    assert.equal(feed({ M: '14.0', B: '13.5' }).length, 2);
    assert.deepEqual(feed({ M: '14.1', B: '13.4' }), []);
    assert.deepEqual(feed({ I: { P: '0.2' } }), []);
    assert.deepEqual(feed({ B: '12.1', M: 'NA' }), ['sensor_system_battery_voltage']);
    assert.deepEqual([h.value('supply_voltage'), h.value('battery_voltage')], [14, 12.1]);
});

test('a fault or tamper asks once which one; the log names it, without the memories', () => {
    const h = harness();
    const fault = (FAULT) => h.updater.update({ STATUS_SYSTEM: [{ ID: '1', FAULT }] });
    fault([]);
    fault(['LOST_BUS']);
    fault(['LOST_BUS']);
    assert.deepEqual(h.reads, ['STATUS_FAULTS']);
    h.updater.handleRead({ STATUS_FAULTS: DATA.STATUS_FAULTS });
    h.updater.handleRead({ STATUS_FAULTS: DATA.STATUS_FAULTS });
    assert.deepEqual(h.log.lines, ['[warn] The panel reports a fault: LOST_BUS (Garage module)']);
    h.updater.update({ STATUS_SYSTEM: [{ ID: '1', TAMPER: ['PANEL'] }] });
    assert.deepEqual(h.reads, ['STATUS_FAULTS', 'STATUS_TAMPERS']);
    h.updater.handleRead({ STATUS_TAMPERS: [{ PANEL: [null, 'x', {}], ZONE: 'x' }, null] });
    assert.match(h.log.lines[1], /tamper: PANEL \(unnamed\)/);
});

test('the network and mobile identifiers of STATUS_CONNECTION never reach the debug file', () => {
    const secret = {
        IP_ADDR: '192.0.2.77', GATEWAY: '192.0.2.1', SUBNET_MASK: '255.255.254.0', DNS_1: '192.0.2.53', DNS_2: '192.0.2.54',
        NETBIOS_NAME: 'HOMEPANEL', SERVER_NAME: 'panel.example', CARRIER: 'ExampleTel', IMEI: '490154203237518',
    };
    const frame = { CMD: 'REALTIME_RES', PAYLOAD: { STATUS_CONNECTION: [{ ID: '1', ETH: { LINK: 'OK', ...secret }, MOBILE: { SIGNAL: '20', ...secret } }] } };
    for (const raw of [JSON.stringify(frame), `x${JSON.stringify(frame)}`]) {
        const captured = captureRawMessage('in', raw);
        const out = `${captured.rawData}${JSON.stringify(captured.parsed)}`;
        for (const value of Object.values(secret)) assert.equal(out.includes(value), false, value);
        assert.ok(out.includes('SIGNAL'));
    }
});

test('the option is a real boolean, off by default; exclusions, names and rooms accept the IDs', () => {
    const client = (options) => new KseniaWebSocketClient('127.0.0.1', 1, false, 'hb', '0000', recordingLog(), options);
    const ids = [...PANEL_DETAIL_SENSOR_IDS, 'sensor_system_partition_12_armed', 'sensor_system_partition_3_alarm'];
    assert.equal(configSchema.exposePanelDetails.default, false);
    const patterns = [
        ROOM_MAPPING_DEVICE_ID_PATTERN, configSchema.excludeSensors.items.pattern,
        configSchema.customNames.items.properties.deviceId.pattern, configSchema.matterOverrides.items.properties.deviceId.pattern,
    ].map((source) => new RegExp(source));
    for (const id of ids) {
        assert.equal(client({ exposePanelDetails: 'true' }).isHiddenByExposurePolicy(id), true);
        assert.equal(client({ exposePanelDetails: true }).isHiddenByExposurePolicy(id), false);
        for (const pattern of patterns) assert.match(id, pattern);
        const log = recordingLog();
        const discovery = new DiscoveryService({ excludeSensors: [id], customNames: [{ deviceId: id, name: 'Mine' }] }, log);
        const device = { id, type: 'sensor', name: 'x', description: '', status: { sensorType: 'contact', value: 0 } };
        assert.equal(discovery.isDeviceExcluded(device), true);
        assert.equal(discovery.getCustomName(device), 'Mine');
        assert.deepEqual(log.lines, []);
    }
    for (const pattern of patterns) assert.doesNotMatch('sensor_system_partition_x_armed', pattern);
});

// Through the real platform, against the mock panel.

const synced = (log, count = 1) => waitFor(() => log.lines.filter((line) => /Initial synchronization completed/.test(line)).length >= count);
const details = (ids) => ids.filter((id) => PANEL_DETAIL_SENSOR_IDS.includes(id) || /partition/.test(id));

async function boot(t, { config = { exposePanelDetails: true }, data = DATA, refuse = [], matter } = {}) {
    const panel = await startMockPanel({ data });
    for (const type of refuse) panel.refuseRealtime.add(type);
    t.after(() => panel.close());
    const { platform, api, log } = createPlatform(t, { port: panel.port, config, matter: matter?.api.matter });
    api.emit('didFinishLaunching');
    await synced(log);
    return { panel, platform, api, log };
}

test('platform, option on: contacts on HomeKit and Matter, voltages on MQTT only, realtime followed', async (t) => {
    const broker = await startFakeBroker(t);
    const matter = makeHbMatterApi();
    const { panel, platform, api, log } = await boot(t, {
        matter, config: { exposePanelDetails: true, mqtt: { enabled: true, broker: broker.url } },
    });
    const contacts = [
        ...PANEL_DETAIL_SENSOR_IDS.filter((id) => !id.endsWith('_voltage')),
        'sensor_system_partition_1_armed', 'sensor_system_partition_1_alarm', 'sensor_system_partition_2_armed', 'sensor_system_partition_2_alarm',
    ].sort();
    assert.deepEqual(details(api.registered).sort(), contacts);
    await waitFor(() => contacts.every((id) => matter.endpoints.has(id)));
    assert.equal([...matter.endpoints.keys()].some((id) => id.endsWith('_voltage')), false);
    const device = (id) => platform.wsClient.getAllDevices().find((d) => d.id === id);
    assert.equal(device('sensor_system_partition_1_armed').name, 'Ground floor Inserita');
    assert.equal(device('sensor_system_supply_voltage').status.value, 14);
    assert.equal(device('sensor_system_update').status.value, 1, 'the installed firmware comes from the login');
    await waitFor(() => broker.packets.some((p) => p.cmd === 'publish' && String(p.payload).includes('"sensorType":"voltage"')));

    panel.realtime({ STATUS_PARTITIONS: [{ ID: '1', ARM: 'IA' }], STATUS_SYSTEM: [{ ID: '1', FAULT: ['LOST_BUS'] }] });
    await waitFor(() => device('sensor_system_partition_1_armed').status.value === 1);
    await waitFor(() => log.lines.some((line) => line.includes('LOST_BUS (Garage module)')));
    assert.deepEqual([...new Set(panel.received.map((m) => m.CMD))].sort(), ['LOGIN', 'READ', 'REALTIME'], 'reads only');
});

test('platform, registration refused: the plugin registers again without the details and the sync completes', async (t) => {
    const { panel, api, log } = await boot(t, { refuse: ['STATUS_PANEL'], data: { STATUS_SYSTEM: [SYSTEM] } });
    assert.equal(panel.logins, 1, 'no reconnection');
    const registrations = panel.received.filter((m) => m.CMD === 'REALTIME').map((m) => m.PAYLOAD.TYPES.length);
    assert.deepEqual(registrations, [10, 9, 6]);
    assert.equal(log.lines.filter((line) => /registering with fewer of them/.test(line)).length, 2);
    assert.equal(log.lines.some((line) => /PARTITIONS read/.test(line) && line.startsWith('[warn]')), false);
    assert.ok(api.registered.includes('sensor_system_alarm_memory'), 'what STATUS_SYSTEM carries still works');
});

test('platform, firmware updates unknown to the panel: only they are given up', async (t) => {
    const { panel, api } = await boot(t, { refuse: ['STATUS_UPDATE'] });
    assert.deepEqual(panel.received.filter((m) => m.CMD === 'REALTIME').map((m) => m.PAYLOAD.TYPES.length), [10, 9]);
    assert.ok(api.registered.includes('sensor_system_cloud'));
    assert.equal(api.registered.includes('sensor_system_update'), false);
});

test('platform, option off: nothing new is asked, registered or exposed', async (t) => {
    const { panel, api } = await boot(t, { config: {} });
    assert.deepEqual(details(api.registered), []);
    assert.deepEqual(panel.received.filter((m) => /PARTITIONS|FAULTS|TAMPERS/.test(m.PAYLOAD_TYPE)), []);
    assert.equal(panel.received.find((m) => m.CMD === 'REALTIME').PAYLOAD.TYPES.length, 6);
});

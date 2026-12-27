'use strict';

// #97: exposeZoneTypes shows motion, smoke and flood zones as such. Off, every zone stays a contact.

const test = require('node:test');
const assert = require('node:assert/strict');
const hap = require('@homebridge/hap-nodejs');

const { parseZoneData } = require('../dist/websocket-client/device-parsers.js');
const { ZoneAccessory } = require('../dist/accessories/zone-accessory.js');
const { buildStateUpdates } = require('../dist/platform/matter-state-updates.js');
const { startMockPanel } = require('./fixtures/lares4-mock-panel.js');
const { createPlatform } = require('./fixtures/platform-session-harness.js');
const { makeHbMatterApi } = require('./fixtures/hb-matter-api.js');
const { waitFor } = require('./fixtures/wait-for.js');

const { Characteristic, Service } = hap;
const zoneOf = (category, enabled = true) => parseZoneData({ ID: '4', DES: 'Zone', CAT: category }, enabled);

test('#97: the category decides the kind only with the option on', () => {
    const kinds = { IMOV: 'motion', emov: 'motion', SMOKE: 'smoke', FIRE: 'smoke', FLOOD: 'leak', PMC: 'contact', CMD: 'contact', GAS: 'contact' };
    for (const [category, kind] of Object.entries(kinds)) {
        assert.equal(zoneOf(category).sensorKind, kind, category);
        assert.equal(zoneOf(category, false).sensorKind, 'contact', `${category}, option off`);
    }
    assert.equal(zoneOf(undefined).sensorKind, 'contact');
});

test('#97: Matter state of each kind, triggered and at rest', () => {
    const updates = (category, open) => {
        const zone = zoneOf(category);
        zone.status.open = open;
        return buildStateUpdates(zone).map(({ clusterName, attributes }) => [clusterName, attributes]);
    };
    assert.deepEqual(updates('IMOV', true), [['occupancySensing', { occupancy: { occupied: true } }]]);
    assert.deepEqual(updates('FLOOD', true), [['booleanState', { stateValue: true }]]);
    assert.deepEqual(updates('PMC', true), [['booleanState', { stateValue: false }]]);
    assert.equal(updates('SMOKE', true)[0][1].smokeState, 2);
    assert.equal(updates('SMOKE', false)[0][1].smokeState, 0);
});

test('#97: HomeKit uses the service of the kind and drops the one it replaces', () => {
    const accessory = new hap.Accessory('Zone', hap.uuid.generate('zone_4'));
    const platformAccessory = {
        UUID: accessory.UUID, displayName: 'Zone', context: { device: zoneOf('IMOV', false) },
        getService: (type) => accessory.getService(type),
        addService: (type) => accessory.addService(type),
        removeService: (service) => accessory.removeService(service),
    };
    const log = { info() {}, warn() {}, error() {}, debug() {} };
    const handler = new ZoneAccessory({ Service, Characteristic, api: { hap }, log, config: {} }, platformAccessory);
    assert.ok(accessory.getService(Service.ContactSensor));

    const motion = zoneOf('IMOV');
    motion.status.open = true;
    motion.status.tampered = true;
    handler.updateStatus(motion);
    assert.equal(accessory.getService(Service.ContactSensor), undefined);
    const service = accessory.getService(Service.MotionSensor);
    assert.equal(service.getCharacteristic(Characteristic.MotionDetected).value, true);
    assert.equal(service.getCharacteristic(Characteristic.StatusTampered).value, 1);
});

for (const enabled of [false, true]) {
    test(`#97: through the platform, option ${enabled ? 'on' : 'off'}`, async (t) => {
        const panel = await startMockPanel({ data: { ZONES: [{ ID: '1', DES: 'Hall', CAT: 'IMOV' }, { ID: '2', DES: 'Door', CAT: 'PMC' }] } });
        t.after(() => panel.close());
        const matter = makeHbMatterApi();
        const { api } = createPlatform(t, { port: panel.port, config: { exposeZoneTypes: enabled }, matter: matter.api.matter });
        api.emit('didFinishLaunching');
        await waitFor(() => matter.endpoints.has('zone_1') && matter.endpoints.has('zone_2'));
        assert.ok((enabled ? 'occupancySensing' : 'booleanState') in matter.endpoints.get('zone_1').clusters);
        assert.ok('booleanState' in matter.endpoints.get('zone_2').clusters);
        panel.realtime({ STATUS_ZONES: [{ ID: '1', STA: 'A', BYP: 'NO', A: 'N', T: 'N', FM: 'F' }] });
        await waitFor(() => {
            const { occupancySensing, booleanState } = matter.endpoints.get('zone_1').clusters;
            return enabled ? occupancySensing.occupancy.occupied === true : booleanState.stateValue === false;
        });
    });
}

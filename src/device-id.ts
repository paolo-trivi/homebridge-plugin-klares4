import type { KseniaDevice } from './types';

export const DEVICE_ID_PREFIXES = [
    'light_',
    'cover_',
    'gate_',
    'sensor_temp_',
    'sensor_hum_',
    'sensor_light_',
    'zone_',
    'thermostat_',
    'scenario_',
] as const;

export type DeviceIdPrefix = (typeof DEVICE_ID_PREFIXES)[number];

const DEVICE_ID_PREFIXES_BY_LENGTH = [...DEVICE_ID_PREFIXES].sort((a, b) => b.length - a.length);

/** The panel's own temperatures (`STATUS_SYSTEM.TEMP`). */
const SYSTEM_TEMPERATURE_IDS = ['sensor_system_temp_in', 'sensor_system_temp_out'] as const;

/** The state of the panel itself, exposed only with `exposePanelStatus`. */
export const PANEL_STATUS_SENSOR_IDS = [
    'sensor_system_armed',
    'sensor_system_alarm',
    'sensor_system_tamper',
    'sensor_system_fault',
    'sensor_system_mains',
    'sensor_system_battery',
    'sensor_system_connection',
] as const;

/** The detail of the state of the panel, exposed only with `exposePanelDetails`; the partitions have a pattern. */
export const PANEL_DETAIL_SENSOR_IDS = [
    'sensor_system_armed_total',
    'sensor_system_armed_partial',
    'sensor_system_alarm_memory',
    'sensor_system_tamper_memory',
    'sensor_system_fault_memory',
    'sensor_system_sim',
    'sensor_system_cloud',
    'sensor_system_network',
    'sensor_system_delay',
    'sensor_system_bypass',
    'sensor_system_update',
    'sensor_system_supply_voltage',
    'sensor_system_battery_voltage',
] as const;

export type PanelDetailSensorId = (typeof PANEL_DETAIL_SENSOR_IDS)[number];
const PARTITION_SENSOR_ID = /^sensor_system_partition_[0-9]+_(armed|alarm)$/;

export function partitionSensorId(partitionId: string, kind: 'armed' | 'alarm'): string {
    return `sensor_system_partition_${partitionId}_${kind}`;
}

export type PanelStatusSensorId = (typeof PANEL_STATUS_SENSOR_IDS)[number];

const PANEL_STATUS_IDS: ReadonlySet<string> = new Set(PANEL_STATUS_SENSOR_IDS);
const SYSTEM_SENSOR_IDS: ReadonlySet<string> = new Set([
    ...SYSTEM_TEMPERATURE_IDS, ...PANEL_STATUS_SENSOR_IDS, ...PANEL_DETAIL_SENSOR_IDS,
]);
const PANEL_DETAIL_IDS: ReadonlySet<string> = new Set(PANEL_DETAIL_SENSOR_IDS);

export function isPanelStatusSensorId(deviceId: string): deviceId is PanelStatusSensorId {
    return PANEL_STATUS_IDS.has(deviceId);
}

export function isPanelDetailSensorId(deviceId: string): boolean {
    return PANEL_DETAIL_IDS.has(deviceId) || PARTITION_SENSOR_ID.test(deviceId);
}

/** The panel's own sensors have no numeric ID: config lists and names use their full ID. */
export function isSystemSensorId(deviceId: string): boolean {
    return SYSTEM_SENSOR_IDS.has(deviceId) || PARTITION_SENSOR_ID.test(deviceId);
}

export const ROOM_MAPPING_DEVICE_ID_PATTERN =
    '^(light_|cover_|gate_|zone_|thermostat_|scenario_)[0-9]+$|^sensor_(temp|hum|light)_[0-9]+$'
    + '|^sensor_system_(temp_(in|out)|armed|alarm|tamper|fault|mains|battery|connection'
    + '|armed_(total|partial)|(alarm|tamper|fault)_memory|sim|cloud|network|delay|bypass|update|(supply|battery)_voltage|partition_[0-9]+_(armed|alarm))$';

export function parseDeviceId(deviceId: string): { prefix: DeviceIdPrefix | null; rawId: string } {
    for (const prefix of DEVICE_ID_PREFIXES_BY_LENGTH) {
        if (deviceId.startsWith(prefix)) {
            return {
                prefix,
                rawId: deviceId.slice(prefix.length),
            };
        }
    }

    return {
        prefix: null,
        rawId: deviceId,
    };
}

export function stripDevicePrefix(deviceId: string): string {
    return parseDeviceId(deviceId).rawId;
}

export function buildDeviceId(prefix: DeviceIdPrefix, rawId: string | number): string {
    return `${prefix}${String(rawId)}`;
}

export function isOutputLikeDevice(device: KseniaDevice): boolean {
    return (
        device.type === 'light' ||
        device.type === 'cover' ||
        device.type === 'gate' ||
        device.type === 'thermostat'
    );
}

/** A voltage has no HomeKit or Matter sensor: it goes to MQTT only. */
export function isMqttOnlyDevice(device: KseniaDevice): boolean {
    return device.type === 'sensor' && device.status.sensorType === 'voltage';
}

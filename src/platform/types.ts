import type { PlatformConfig } from 'homebridge';

import type { CoverAccessory } from '../accessories/cover-accessory';
import type { GateAccessory } from '../accessories/gate-accessory';
import type { LightAccessory } from '../accessories/light-accessory';
import type { ScenarioAccessory } from '../accessories/scenario-accessory';
import type { SensorAccessory } from '../accessories/sensor-accessory';
import type { ThermostatAccessory } from '../accessories/thermostat-accessory';
import type { ZoneAccessory } from '../accessories/zone-accessory';
import type { DomusThermostatConfig, KsaImportConfig, MqttConfig, RoomMappingConfig } from '../types';
import type { OutputOptIn, ScenarioOptIn } from '../types';
import type { MatterOverridesConfig, MatterRecoveryRequestsConfig } from './matter-override-config';
import type { CustomNamesConfig } from './custom-names-config';

export type AccessoryHandler =
    | LightAccessory
    | CoverAccessory
    | GateAccessory
    | SensorAccessory
    | ZoneAccessory
    | ThermostatAccessory
    | ScenarioAccessory;

/**
 * Per-type Matter exposure switches. `false` hides that whole Lares4 device
 * type from Matter controllers (Alexa/Google/Apple via Matter); HAP and the
 * MQTT bridge are unaffected. Missing keys default to exposed.
 */
export interface MatterExposureConfig {
    zones?: boolean;
    sensors?: boolean;
    scenarios?: boolean;
    lights?: boolean;
    covers?: boolean;
    gates?: boolean;
    thermostats?: boolean;
}

export interface MatterDeviceOverride {
    exposed?: boolean;
    name?: string;
}

export interface ResolvedDeviceNames {
    sourceName: string;
    customName?: string;
    effectiveSharedName: string;
    matterOverrideName?: string;
    matterName: string;
    nameSource: 'source' | 'custom-name' | 'matter-override';
}

export interface ResolvedMatterPolicy {
    exposed: boolean;
    displayName: string;
    exposureSource: 'global-exclusion' | 'device-override' | 'category' | 'default';
    names: ResolvedDeviceNames;
}

/**
 * The config exactly as Homebridge hands it over: anything the user can write
 * in `config.json`, so every key is `unknown` until `resolveRuntimeConfig`
 * validates it (`runtime-config.ts`).
 */
export interface RawLares4Config extends PlatformConfig {
    ip?: unknown;
    sender?: unknown;
    pin?: unknown;
    https?: unknown;
    port?: unknown;
    debug?: unknown;
    logLevel?: unknown;
    maxSeconds?: unknown;
    reconnectInterval?: unknown;
    heartbeatInterval?: unknown;
    commandTimeoutMs?: unknown;
    allowInsecureTls?: unknown;
    excludeZones?: unknown;
    excludeOutputs?: unknown;
    excludeSensors?: unknown;
    excludeScenarios?: unknown;
    exposePartialArmScenarios?: unknown;
    exposePanelStatus?: unknown;
    exposePanelDetails?: unknown;
    exposeZoneTypes?: unknown;
    exposeOutputs?: unknown;
    exposeScenarios?: unknown;
    matterExposure?: unknown;
    matterOverrides?: unknown;
    matterRecoveryRequests?: unknown;
    matterUnregisterTimeoutMs?: unknown;
    customNames?: unknown;
    scenarioAutoOffDelay?: unknown;
    coverStepSize?: unknown;
    temperatureDefaults?: unknown;
    devicesSummaryDelay?: unknown;
    mqtt?: unknown;
    roomMapping?: unknown;
    domusThermostat?: unknown;
    ksaImport?: unknown;
    generateDebugFile?: unknown;
    debugCaptureDurationMs?: unknown;
    /** Removed in 2.3.0: tolerated in existing configs, never read (`reportDeprecatedKeys`). */
    telemetry?: unknown;
}

/**
 * The config as the rest of the plugin reads it (`platform.config`): the keys
 * the plugin consumes already validated and normalized by `resolveRuntimeConfig`
 * (booleans are real booleans, numbers are inside the schema limits, lists are
 * clean). Consumers should prefer `platform.runtimeConfig`, where nothing is
 * optional; this shape stays for the code that still reads `platform.config`.
 */
export interface Lares4Config extends PlatformConfig {
    ip?: string;
    sender?: string;
    pin?: string;
    https?: boolean;
    port?: number;
    debug?: boolean;
    logLevel?: number;
    maxSeconds?: number;
    reconnectInterval?: number;
    heartbeatInterval?: number;
    commandTimeoutMs?: number;
    allowInsecureTls?: boolean;
    excludeZones?: string[];
    excludeOutputs?: string[];
    excludeSensors?: string[];
    excludeScenarios?: string[];
    /** Expose PARTIAL (partial-arm) scenarios. Default false; ARM/DISARM are never exposed. */
    exposePartialArmScenarios?: boolean;
    /** Expose the state of the panel itself (armed, alarm, tamper, faults) as read-only sensors. Default false. */
    exposePanelStatus?: boolean;
    /** Expose the detail of the state of the panel (partitions, memories, SIM, cloud, voltages). Default false. */
    exposePanelDetails?: boolean;
    /** Show motion, smoke and flood zones as such instead of as contacts. Default false. */
    exposeZoneTypes?: boolean;
    /** Outputs of an unrecognized category (GEN, IRR, none) exposed anyway: `[{ outputId, exposeAs }]`. */
    exposeOutputs?: OutputOptIn[];
    /** Scenarios of an unrecognized category exposed anyway: `[{ scenarioId }]`. */
    exposeScenarios?: ScenarioOptIn[];
    matterExposure?: MatterExposureConfig;
    /** Map keyed by device ID, or the array form the Homebridge UI preserves. */
    matterOverrides?: MatterOverridesConfig;
    matterRecoveryRequests?: MatterRecoveryRequestsConfig;
    /** Unregister observation budget in ms (default 3000). */
    matterUnregisterTimeoutMs?: number;
    /** Array of `{ deviceId, name }` (UI-safe) or the legacy category map. */
    customNames?: CustomNamesConfig;
    scenarioAutoOffDelay?: number;
    coverStepSize?: number;
    temperatureDefaults?: {
        target?: number;
        min?: number;
        max?: number;
        step?: number;
    };
    devicesSummaryDelay?: number;
    mqtt?: MqttConfig;
    roomMapping?: RoomMappingConfig;
    domusThermostat?: DomusThermostatConfig;
    ksaImport?: KsaImportConfig;
    generateDebugFile?: boolean;
    /**
     * Duration (in ms) of the boot-time debug capture when `generateDebugFile` is true.
     * Default 60_000 (60s). Increase to ~600_000 (10 minutes) on Matter-only setups where
     * Apple Home needs several minutes to re-sync the mesh after a child-bridge restart
     * — otherwise the capture window closes before you can reproduce the issue from HomeKit.
     */
    debugCaptureDurationMs?: number;
}

export interface DeviceListItem {
    id: string;
    name: string;
    type: string;
    description: string;
    fullId: string;
}

export interface DevicesList {
    zones: DeviceListItem[];
    outputs: DeviceListItem[];
    sensors: DeviceListItem[];
    scenarios: DeviceListItem[];
    lastUpdated: string;
}

import type { CharacteristicValue, PlatformAccessory, Service } from 'homebridge';
import type { Lares4Platform } from '../platform';
import type { KseniaZone, ZoneSensorKind } from '../types';
import { PLUGIN_VERSION } from '../plugin-version';
import { sanitizeHapDisplayName } from '../display-name';

interface ZoneService {
    service: 'ContactSensor' | 'MotionSensor' | 'SmokeSensor' | 'LeakSensor';
    state: 'ContactSensorState' | 'MotionDetected' | 'SmokeDetected' | 'LeakDetected';
}

const SERVICES: Readonly<Record<ZoneSensorKind, ZoneService>> = {
    contact: { service: 'ContactSensor', state: 'ContactSensorState' },
    motion: { service: 'MotionSensor', state: 'MotionDetected' },
    smoke: { service: 'SmokeSensor', state: 'SmokeDetected' },
    leak: { service: 'LeakSensor', state: 'LeakDetected' },
};

/**
 * Zone Accessory Handler
 * Handles the HomeKit sensor service of a Ksenia Lares4 zone: a ContactSensor,
 * or the one for its type with `exposeZoneTypes`.
 */
export class ZoneAccessory {
    private service: Service;
    private kind: ZoneSensorKind;
    public device: KseniaZone;
    private lastOpen: boolean;
    private lastActive: boolean;
    private lastFault: boolean;
    private lastBypassed: boolean;
    private lastTampered: boolean;

    constructor(
        private readonly platform: Lares4Platform,
        private readonly accessory: PlatformAccessory,
    ) {
        this.device = accessory.context.device as KseniaZone;
        this.lastOpen = this.device.status.open;
        this.lastActive = this.isZoneActive(this.device);
        this.lastFault = this.device.status.fault;
        this.lastBypassed = this.device.status.bypassed;
        this.lastTampered = this.isTampered(this.device);

        const accessoryInfoService = this.accessory.getService(
            this.platform.Service.AccessoryInformation,
        );
        if (accessoryInfoService) {
            accessoryInfoService
                .setCharacteristic(this.platform.Characteristic.Manufacturer, 'Ksenia')
                .setCharacteristic(this.platform.Characteristic.Model, 'Lares4 Security Zone')
                .setCharacteristic(
                    this.platform.Characteristic.SerialNumber,
                    this.device.id || `lares4-${accessory.UUID.slice(0, 8)}`,
                )
                .setCharacteristic(this.platform.Characteristic.FirmwareRevision, PLUGIN_VERSION);
        }

        this.kind = this.device.sensorKind ?? 'contact';
        this.service = this.setupService();
        this.updateCharacteristics();
    }

    private setupService(): Service {
        const { Service: services, Characteristic: characteristics } = this.platform;
        // The service of another kind, left by a change of `exposeZoneTypes` or of the zone on the panel.
        for (const { service: other } of Object.values(SERVICES)) {
            const stale = other === SERVICES[this.kind].service ? undefined : this.accessory.getService(services[other]);
            if (stale) this.accessory.removeService(stale);
        }
        const type = services[SERVICES[this.kind].service];
        const service = this.accessory.getService(type) ?? this.accessory.addService(type);

        service.setCharacteristic(this.platform.Characteristic.Name, sanitizeHapDisplayName(this.device.name, this.device.id));

        service
            .getCharacteristic(characteristics[SERVICES[this.kind].state])
            .onGet(this.getContactState.bind(this));

        service
            .getCharacteristic(this.platform.Characteristic.StatusActive)
            .onGet(this.getStatusActive.bind(this));

        service
            .getCharacteristic(this.platform.Characteristic.StatusFault)
            .onGet(this.getStatusFault.bind(this));

        service
            .getCharacteristic(this.platform.Characteristic.StatusTampered)
            .onGet(this.getStatusTampered.bind(this));
        return service;
    }

    private stateValue(open: boolean): CharacteristicValue {
        return this.kind === 'motion' ? open : open ? 1 : 0;
    }

    public async getContactState(): Promise<CharacteristicValue> {
        // 0 = contact detected (closed), 1 = contact not detected (open); for the other kinds, detected or not
        return this.stateValue(this.device.status.open);
    }

    public async getStatusActive(): Promise<CharacteristicValue> {
        return this.isZoneActive(this.device);
    }

    public async getStatusFault(): Promise<CharacteristicValue> {
        // 0 = no fault, 1 = general fault
        return this.device.status.fault ? 1 : 0;
    }

    /**
     * 0 = not tampered, 1 = tampered, from the zone's current state. A bypass is
     * not a tamper: it is expressed by StatusActive=false.
     */
    public async getStatusTampered(): Promise<CharacteristicValue> {
        return this.isTampered(this.device) ? 1 : 0;
    }

    private updateCharacteristics(): void {
        this.service.updateCharacteristic(
            this.platform.Characteristic[SERVICES[this.kind].state],
            this.stateValue(this.device.status.open),
        );

        this.service.updateCharacteristic(
            this.platform.Characteristic.StatusActive,
            this.isZoneActive(this.device),
        );

        this.service.updateCharacteristic(
            this.platform.Characteristic.StatusFault,
            this.device.status.fault ? 1 : 0,
        );

        this.service.updateCharacteristic(
            this.platform.Characteristic.StatusTampered,
            this.isTampered(this.device) ? 1 : 0,
        );
    }

    public updateStatus(newDevice: KseniaZone): void {
        this.device = newDevice;
        const kind = newDevice.sensorKind ?? 'contact';
        if (kind !== this.kind) {
            this.kind = kind;
            this.service = this.setupService();
        }
        const newOpen = newDevice.status.open;
        const newActive = this.isZoneActive(newDevice);
        const newFault = newDevice.status.fault;
        const newBypassed = newDevice.status.bypassed;

        this.service.updateCharacteristic(
            this.platform.Characteristic[SERVICES[this.kind].state],
            this.stateValue(newOpen),
        );

        if (this.lastOpen !== newOpen) {
            this.platform.log.debug(
                `${this.device.name}: ${newOpen ? 'Open' : 'Closed'}`,
            );
        }

        this.service.updateCharacteristic(
            this.platform.Characteristic.StatusActive,
            newActive,
        );

        if (this.lastActive !== newActive) {
            this.platform.log.debug(
                `${this.device.name}: ${newActive ? 'Active' : 'Inactive'}`,
            );
        }

        this.service.updateCharacteristic(
            this.platform.Characteristic.StatusFault,
            newFault ? 1 : 0,
        );

        if (this.lastFault !== newFault && newFault) {
            this.platform.log.warn(`${this.device.name}: Fault detected`);
        }

        if (this.lastBypassed !== newBypassed && newBypassed) {
            this.platform.log.warn(`${this.device.name}: Zone bypassed`);
        }

        const newTampered = this.isTampered(newDevice);
        this.service.updateCharacteristic(this.platform.Characteristic.StatusTampered, newTampered ? 1 : 0);
        if (this.lastTampered !== newTampered && newTampered) {
            this.platform.log.warn(`${this.device.name}: Tamper detected`);
        }

        this.lastOpen = newOpen;
        this.lastActive = newActive;
        this.lastFault = newFault;
        this.lastBypassed = newBypassed;
        this.lastTampered = newTampered;
        this.platform.log.debug(`Updated zone state ${this.device.name}: ${this.getZoneStatusString()}`);
    }
    private isZoneActive(device: KseniaZone): boolean {
        return !device.status.bypassed;
    }

    private isTampered(device: KseniaZone): boolean {
        return device.status.tampered === true;
    }

    private getZoneStatusString(): string {
        const status: string[] = [];
        if (this.device.status.open) status.push('Open');
        if (this.device.status.armed) status.push('Armed');
        if (this.device.status.fault) status.push('Fault');
        if (this.device.status.bypassed) status.push('Bypassed');
        if (this.isTampered(this.device)) status.push('Tampered');

        return status.length > 0 ? status.join(', ') : 'OK';
    }
}

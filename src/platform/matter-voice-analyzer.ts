import { createHash } from 'crypto';
import { utf8Length } from '../display-name';
import type { KseniaDevice } from '../types';
import type { MatterNameMapEntry } from './matter-name-map';

const ABBREVIATIONS: Record<string, string> = {
    sens: 'sensore',
    tapp: 'tapparella',
    term: 'termostato',
    cab: 'cabina',
    balc: 'balcone',
    tv: 'televisione',
};

const SINGULAR: Record<string, string> = {
    luci: 'luce',
    finestre: 'finestra',
    tapparelle: 'tapparella',
    sensori: 'sensore',
    cancelli: 'cancello',
    scenari: 'scenario',
    termostati: 'termostato',
};

const ACTION_VERBS = new Set(['accendi', 'spegni', 'apri', 'chiudi', 'attiva', 'inserisci']);
const GLOBAL_INTENTS = new Set(['spegni tutto', 'accendi tutto', 'apri tutto', 'chiudi tutto']);
const PASSIVE_TYPES = new Set(['zone', 'sensor']);

export type LexicalEvidence =
    | 'exact'
    | 'normalized'
    | 'abbreviation'
    | 'singular-plural'
    | 'prefix'
    | 'containment'
    | 'artificial-suffix-root'
    | 'truncation-loss';

export type VoiceRiskReason =
    | 'room-equality'
    | 'intent-collision'
    | 'scenario-verb-entity'
    | 'active-passive-shadow'
    | 'cross-type-conflict';

export interface NormalizedVoiceName {
    literal: string;
    normalized: string;
    expanded: string;
    singular: string;
    tokens: string[];
}

export interface VoiceCollisionFinding {
    leftId: string;
    leftName: string;
    rightId: string;
    rightName: string;
    score: number;
    severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
    lexicalEvidence: LexicalEvidence[];
    riskReasons: VoiceRiskReason[];
}

export interface VoiceAnalysisResult {
    findings: VoiceCollisionFinding[];
    hash: string;
}

function basicNormalize(value: string): string {
    return value.normalize('NFKC')
        .toLocaleLowerCase('it-IT')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
        .replace(/\s+/g, ' ');
}

export function normalizeVoiceName(value: string): NormalizedVoiceName {
    const literal = basicNormalize(value);
    const rawTokens = literal.split(' ').filter(Boolean);
    const expandedTokens = rawTokens.map((token) => ABBREVIATIONS[token] ?? token);
    const singularTokens = expandedTokens.map((token) => SINGULAR[token] ?? token);
    return {
        literal,
        normalized: literal.normalize('NFD').replace(/\p{M}/gu, ''),
        expanded: expandedTokens.join(' '),
        singular: singularTokens.join(' '),
        tokens: singularTokens,
    };
}

function isPrefix(a: string[], b: string[]): boolean {
    const shorter = a.length <= b.length ? a : b;
    const longer = a.length <= b.length ? b : a;
    return shorter.length > 0 && shorter.length < longer.length
        && shorter.every((token, index) => token === longer[index]);
}

function isContainment(a: string[], b: string[]): boolean {
    const left = new Set(a);
    const right = new Set(b);
    const smaller = left.size <= right.size ? left : right;
    const larger = left.size <= right.size ? right : left;
    return smaller.size > 0 && smaller.size < larger.size
        && [...smaller].every((token) => larger.has(token));
}

function severity(score: number): VoiceCollisionFinding['severity'] {
    if (score >= 90) return 'CRITICAL';
    if (score >= 70) return 'HIGH';
    if (score >= 45) return 'MEDIUM';
    return 'LOW';
}

// Lengths in UTF-8 bytes, as the Matter name limit is counted.
function hasTruncationLoss(device: KseniaDevice, entry: MatterNameMapEntry): boolean {
    const finalAtLimit = utf8Length(entry.name) === 32 && entry.name !== entry.base;
    const baseAtLimit = utf8Length(entry.base) === 32 && utf8Length(device.name.normalize('NFKC')) > 32;
    return finalAtLimit || baseAtLimit;
}

/** Everything a pair comparison needs about one device, computed once per device. */
interface AnalyzedDevice {
    device: KseniaDevice;
    entry: MatterNameMapEntry;
    name: NormalizedVoiceName;
    baseSingular: string;
    truncationLoss: boolean;
}

function analyzeDevice(device: KseniaDevice, entry: MatterNameMapEntry): AnalyzedDevice {
    return {
        device,
        entry,
        name: normalizeVoiceName(entry.name),
        baseSingular: normalizeVoiceName(entry.base).singular,
        truncationLoss: hasTruncationLoss(device, entry),
    };
}

function analyzePair(leftItem: AnalyzedDevice, rightItem: AnalyzedDevice): VoiceCollisionFinding | undefined {
    const { device: left, entry: leftEntry, name: a } = leftItem;
    const { device: right, entry: rightEntry, name: b } = rightItem;
    const evidence: LexicalEvidence[] = [];
    let base = 0;

    if (a.literal === b.literal) {
        evidence.push('exact');
        base = 100;
    } else if (a.normalized === b.normalized) {
        evidence.push('normalized');
        base = 96;
    } else if (a.expanded === b.expanded) {
        evidence.push('abbreviation');
        base = 88;
    } else if (a.singular === b.singular) {
        evidence.push('singular-plural');
        base = 88;
    } else if (leftItem.baseSingular === rightItem.baseSingular) {
        evidence.push('artificial-suffix-root');
        base = 94;
    } else if (isPrefix(a.tokens, b.tokens)) {
        evidence.push('prefix');
        base = 76;
    } else if (isContainment(a.tokens, b.tokens)) {
        evidence.push('containment');
        base = 58;
    }
    if (base === 0) return undefined;

    const truncationLoss = leftItem.truncationLoss || rightItem.truncationLoss;
    if (truncationLoss) evidence.push('truncation-loss');

    const risks: VoiceRiskReason[] = [];
    const onePassive = PASSIVE_TYPES.has(left.type) !== PASSIVE_TYPES.has(right.type);
    if (onePassive) risks.push('active-passive-shadow');
    if (left.type !== right.type) risks.push('cross-type-conflict');
    const scenario = left.type === 'scenario' ? a : right.type === 'scenario' ? b : undefined;
    const entity = left.type === 'scenario' ? b : a;
    if (scenario && ACTION_VERBS.has(scenario.tokens[0] ?? '')
        && scenario.tokens.slice(1).join(' ') === entity.singular) {
        risks.push('scenario-verb-entity');
        base = Math.max(base, 92);
    }
    const score = Math.min(
        100,
        base + (onePassive ? 8 : 0) + (left.type !== right.type ? 6 : 0) + (truncationLoss ? 8 : 0),
    );
    return {
        leftId: left.id,
        leftName: leftEntry.name,
        rightId: right.id,
        rightName: rightEntry.name,
        score,
        severity: severity(score),
        lexicalEvidence: evidence,
        riskReasons: risks,
    };
}

export function analyzeMatterVoiceCollisions(
    devices: Iterable<KseniaDevice>,
    entries: Map<string, MatterNameMapEntry>,
    roomNames: string[] = [],
): VoiceAnalysisResult {
    const liveDevices = [...devices].filter((device) => !entries.get(device.id)?.reserved)
        .sort((a, b) => a.id.localeCompare(b.id));
    const analyzed: AnalyzedDevice[] = [];
    for (const device of liveDevices) {
        const entry = entries.get(device.id);
        if (entry) analyzed.push(analyzeDevice(device, entry));
    }
    const findings: VoiceCollisionFinding[] = [];
    for (let left = 0; left < analyzed.length; left += 1) {
        for (let right = left + 1; right < analyzed.length; right += 1) {
            const a = analyzed[left];
            const b = analyzed[right];
            const finding = a && b ? analyzePair(a, b) : undefined;
            if (finding) findings.push(finding);
        }
    }
    const roomKeys = roomNames.map((room) => ({ room, key: normalizeVoiceName(room).singular }));
    for (const { device, entry, name } of analyzed) {
        const normalized = name.singular;
        if (device.type === 'scenario' && GLOBAL_INTENTS.has(normalized)) {
            findings.push(namespaceFinding(device, entry.name, 'intent:global', normalized, 100, 'intent-collision'));
        }
        for (const { room, key } of roomKeys) {
            if (normalized === key) {
                findings.push(namespaceFinding(device, entry.name, `room:${room}`, room, 100, 'room-equality'));
            }
        }
    }
    findings.sort((a, b) => b.score - a.score
        || a.leftId.localeCompare(b.leftId)
        || a.rightId.localeCompare(b.rightId));
    const hash = createHash('sha256').update(JSON.stringify(findings)).digest('hex').slice(0, 16);
    return { findings, hash };
}

function namespaceFinding(
    device: KseniaDevice,
    name: string,
    rightId: string,
    rightName: string,
    score: number,
    reason: VoiceRiskReason,
): VoiceCollisionFinding {
    return {
        leftId: device.id,
        leftName: name,
        rightId,
        rightName,
        score,
        severity: severity(score),
        lexicalEvidence: ['exact'],
        riskReasons: [reason],
    };
}

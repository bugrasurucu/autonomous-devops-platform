import {
    Activity, Ban, BookOpen, Clock, CreditCard, Info, LogOut, Menu, Moon, Sun, X, Bell, Bot, Boxes, Brain, CircleCheck, CircleDollarSign, CirclePlay, CircleX, Cloud, CloudUpload, Cpu, Database,
    Download, Eye, FileCheck2, FileText, Flame, Folder, FolderOpen, Gauge, Gem, GitBranch, Globe, HardDrive, Key, Layers, Leaf,
    Lightbulb, Link as LinkIcon, Lock, Network, Package, Plug, Puzzle, Radar, RefreshCw, Rocket, ScanSearch, Search, Server, Settings,
    Shield, ShieldCheck, Siren, Star, Tag, Terminal, Trash2, TriangleAlert, Upload, User, Users, Wrench, Zap,
} from 'lucide-react';
import type { LucideProps } from 'lucide-react';
import type { ComponentType } from 'react';

/** One icon vocabulary for the whole product (replaces emoji). Names describe the meaning, not the picture. */
const ICONS = {
    rocket: Rocket, agent: Bot, globe: Globe, shield: Shield, 'shield-check': ShieldCheck, cost: CircleDollarSign, package: Package,
    search: Search, refresh: RefreshCw, lock: Lock, chart: Activity, warning: TriangleAlert, cloud: Cloud, cluster: Boxes, bell: Bell,
    wrench: Wrench, branch: GitBranch, build: Layers, brain: Brain, doc: FileText, gem: Gem, eye: Eye, star: Star, key: Key,
    folder: Folder, 'folder-open': FolderOpen, leaf: Leaf, plug: Plug, disk: HardDrive, trash: Trash2, ban: Ban, puzzle: Puzzle, tag: Tag,
    idea: Lightbulb, user: User, users: Users, radar: Radar, fire: Flame, siren: Siren, link: LinkIcon, settings: Settings, up: Upload,
    down: Download, play: CirclePlay, ok: CircleCheck, fail: CircleX, db: Database, scan: ScanSearch, lint: FileCheck2, model: Gauge,
    deploy: CloudUpload, clock: Clock, info: Info, card: CreditCard, logout: LogOut, menu: Menu, moon: Moon, sun: Sun, close: X, book: BookOpen, terminal: Terminal, server: Server, network: Network, cpu: Cpu, zap: Zap,
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = '1em', strokeWidth = 1.75, ...rest }: { name: IconName; size?: number | string } & Omit<LucideProps, 'size'>) {
    const C = ICONS[name] as ComponentType<LucideProps>;
    return <C size={size} strokeWidth={strokeWidth} aria-hidden="true" style={{ flex: 'none', verticalAlign: '-0.2em' }} {...rest} />;
}

/** The API still sends emoji for agent marks and log lines; the UI shows them as icons instead. */
const EMOJI_ICON: Record<string, IconName> = {
    '🔍': 'search', '🏗': 'build', '💰': 'cost', '🔄': 'refresh', '🛡': 'shield', '🧩': 'puzzle', '🤖': 'agent', '🚀': 'rocket', '🔧': 'wrench',
    '📦': 'package', '🔒': 'lock', '📊': 'chart', '☁': 'cloud', '🧠': 'brain', '🌐': 'globe', '⚡': 'zap', '🔔': 'bell', '🔥': 'fire',
};
const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{2B06}\u{2B07}\u{23E9}-\u{23FA}\u{2139}]\u{FE0F}?\s?/gu;

export function Glyph({ value, fallback }: { value?: string | null; fallback?: React.ReactNode }) {
    const key = (value ?? '').replace(/️/g, '');
    const name = EMOJI_ICON[key] ?? (key in ICONS ? (key as IconName) : null);
    return name ? <Icon name={name} /> : <>{fallback ?? (key ? key.slice(0, 1) : null)}</>;
}

export const stripEmoji = (text: string): string => text.replace(EMOJI_RE, '');

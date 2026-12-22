/**
 * The node whose price the Kubernetes target is charged against. A cluster is paid for by the node, so the workload costs
 * its share of one: the larger of its CPU share and its memory share, since what it reserves of either is gone for others.
 *
 * KUBERNETES_NODE is "<price per hour in USD, or Azure VM size>/<vCPU>/<memory in GiB>":
 *   0.0832/2/8            any cluster, at the price you pay for a node
 *   Standard_D4s_v5/4/16  an AKS node, priced live when LIVE_PRICING includes azure
 */
export interface KubernetesNode {
    /** the Azure VM size, or null when the price was given */
    sku: string | null;
    /** null when it is known only from the live price list */
    hourUsd: number | null;
    vcpu: number;
    gib: number;
}

export const DEFAULT_NODE: KubernetesNode = { sku: 'Standard_D2s_v5', hourUsd: 0.096, vcpu: 2, gib: 8 };

/** Null when the value is not in the format above. */
export function parseKubernetesNode(raw: string): KubernetesNode | null {
    const m = /^([A-Za-z0-9_.]{1,40})\/(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/.exec(raw.trim());
    if (!m) return null;
    const vcpu = Number(m[2]);
    const gib = Number(m[3]);
    if (!vcpu || !gib) return null;
    if (/^\d+(\.\d+)?$/.test(m[1])) return Number(m[1]) > 0 ? { sku: null, hourUsd: Number(m[1]), vcpu, gib } : null;
    if (!/^Standard_\w+$/.test(m[1])) return null;
    return { sku: m[1], hourUsd: m[1] === DEFAULT_NODE.sku ? DEFAULT_NODE.hourUsd : null, vcpu, gib };
}

/** The configured node; the default one when KUBERNETES_NODE is unset. Null when it is set to something unreadable. */
export function kubernetesNode(env: NodeJS.ProcessEnv = process.env): KubernetesNode | null {
    const raw = env.KUBERNETES_NODE?.trim();
    return raw ? parseKubernetesNode(raw) : DEFAULT_NODE;
}

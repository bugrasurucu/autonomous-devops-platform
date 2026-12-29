'use strict';
/**
 * Orbitron runner - the ONLY component that touches the Docker socket.
 *
 * A deliberately narrow HTTP API, so that a compromised API server cannot ask the host's Docker daemon for
 * arbitrary things:
 *   - releases build a repository's source from a fixed set of hosts (GitHub, GitLab, Bitbucket); the caller
 *     never supplies an image, command, mount, env or docker flag
 *   - images are tagged orbitron-app-<id>:<tag> and only those can be run again (rollback)
 *   - container names must match orbitron-live-<[a-z0-9]+>; host ports 4500-4899; memory <= 2048 MB, cpus <= 4
 *   - scans and LocalStack provisioning run in locked-down one-shot jobs of the scanner image
 *   - Kubernetes releases (RUNNER_KUBERNETES=on) build the same way, then apply the generated manifests to a cluster
 *     through kubectl jobs: allow-listed namespaced kinds only, into orbitron-<id> with the restricted Pod Security
 *     Standard, a quota and container limits; the runner sets the image, pull policy and environment itself
 *   - an app's variables arrive with the release and are handed on through a private file (or a Kubernetes Secret), so
 *     no value is in a docker argument, an image layer or an answer
 *   - every request needs `Authorization: Bearer $RUNNER_TOKEN`; the server refuses to start without a token
 * No dependencies; docker is invoked with execFile/spawn (no shell).
 */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

const PORT_MIN = 4500, PORT_MAX = 4899, MAX_MEMORY_MB = 2048, MAX_CPUS = 4, MAX_BODY = 600 * 1024;
const NAME_RE = /^orbitron-live-[a-z0-9]{1,64}$/;
const SCAN_TOOLS = new Set(['validate', 'checkov', 'hadolint']);
const SCAN_MAX_FILES = 50, SCAN_MAX_FILE = 256 * 1024, SCAN_MAX_TOTAL = 4 * 1024 * 1024, SCAN_MAX_OUT = 8 * 1024 * 1024;
const SCAN_BODY_LIMIT = 6 * 1024 * 1024;

function safeRelPath(name) {
    if (typeof name !== 'string' || !name || name.includes('\0')) return null;
    const n = path.posix.normalize(name.replace(/\\/g, '/'));
    if (n.startsWith('/') || n === '..' || n.startsWith('../') || n === '.' || n.endsWith('/')) return null;
    return n;
}

const PROVISION_HOSTS = new Set(['host.docker.internal', 'localstack']);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const REGION_RE = /^[a-z]{2}(-[a-z]+)+-\d$/;
const PROVISION_ACTIONS = new Set(['plan', 'apply', 'destroy']);
// Real AWS accounts: there is no destroy here, on purpose.
const CLOUD_ACTIONS = new Set(['plan', 'apply', 'discard']);
const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const STATE_KEY_RE = /^[a-z0-9][a-z0-9-]{0,62}\.tfstate$/;
const CREDENTIAL_RE = /^[A-Za-z0-9+/=_-]{1,8192}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const VOLUME_RE = /^[a-z0-9][a-z0-9_.-]{0,62}$/;
const DEFAULT_MIRROR = 'hashicorp/aws=~> 6.0;hashicorp/random=~> 3.0;hashicorp/null=~> 3.0;hashicorp/archive=~> 2.0';
const MIRROR_ITEM_RE = /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*=[~><=! 0-9.,-]{1,40}$/;

// Release builds: source archives come only from these hosts; the path is built here, never taken from the caller.
// A Map, so a host name from a request can never reach an object's inherited methods.
const SOURCE_HOSTS = new Map([
    ['github', (repo, ref) => ({ url: `https://api.github.com/repos/${repo}/tarball/${encodeURIComponent(ref)}`, auth: (t) => ({ Authorization: `Bearer ${t}` }) })],
    ['gitlab', (repo, ref) => ({ url: `https://gitlab.com/api/v4/projects/${encodeURIComponent(repo)}/repository/archive.tar.gz?sha=${encodeURIComponent(ref)}`, auth: (t) => ({ 'PRIVATE-TOKEN': t }) })],
    ['bitbucket', (repo, ref) => ({ url: `https://bitbucket.org/${repo}/get/${encodeURIComponent(ref)}.tar.gz`, auth: (t) => ({ Authorization: `Bearer ${t}` }) })],
]);
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}(\/[A-Za-z0-9_.-]{1,100}){1,4}$/;
const REF_RE = /^[A-Za-z0-9._\/-]{1,120}$/;
const IMAGE_RE = /^orbitron-app-[a-z0-9]{1,64}:[a-z0-9][a-z0-9._-]{0,63}$/;
const TAG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
// a folder inside the repository (one service of a monorepo): relative, plain segments, no `.` or `..`
const DIR_RE = /^[A-Za-z0-9_.-]{1,100}(\/[A-Za-z0-9_.-]{1,100}){0,7}$/;
const PROBE_PATH_RE = /^\/[A-Za-z0-9._~\/-]{0,100}$/;
const MAX_SOURCE_BYTES = 200 * 1024 * 1024;
const MAX_DOCKERFILE = 64 * 1024;

// Kubernetes releases: the kinds a release may hold. All namespaced; the runner makes the Namespace itself.
const KUBE_KINDS = new Map([
    ['v1/Namespace', 'namespace'],
    ['v1/ServiceAccount', 'serviceaccount'],
    ['apps/v1/Deployment', 'deployment'],
    ['v1/Service', 'service'],
    ['policy/v1/PodDisruptionBudget', 'pdb'],
    ['autoscaling/v2/HorizontalPodAutoscaler', 'hpa'],
    ['networking.k8s.io/v1/NetworkPolicy', 'networkpolicy'],
]);
const KUBE_NAME_RE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
const KUBE_IMAGES_RE = /^(kind:[a-z0-9][a-z0-9.-]{0,62}|registry:[a-z0-9][a-z0-9.-]{0,252}(:\d{1,5})?)$/;
const NETWORK_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
const MAX_MANIFEST_BYTES = 256 * 1024;

// An app's variables. PORT and PATH stay what the runner and the image say; a value is one line, as docker's env files are.
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
const ENV_RESERVED = new Map([['PORT', 'the runner'], ['PATH', 'the image']]);
const MAX_ENV = 100, MAX_ENV_VALUE = 16 * 1024, MAX_ENV_TOTAL = 64 * 1024;
const VARIABLES = 'orbitron-variables';
const VARIABLES_VERSION = 'orbitron.dev/variables';

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const refuse = (msg) => Object.assign(new Error(msg), { status: 400 });
function onlyKeys(o, keys, where) {
    const extra = Object.keys(o).find((k) => !keys.includes(k));
    if (extra) throw refuse(`${where}: ${extra.slice(0, 60)} is not allowed in a runner release`);
}
function stringMap(m, where) {
    if (m === undefined) return undefined;
    const ok = isObj(m) && Object.keys(m).length <= 40 && Object.entries(m).every(([k, v]) => typeof v === 'string' && k.length <= 253 && v.length <= 2048);
    if (!ok) throw refuse(`${where} must be a map of strings`);
    return m;
}

/** Checks an app's variables: null when the request has none to say, otherwise [name, value] pairs. Never quotes a value. */
function checkEnv(env) {
    if (env === undefined) return null;
    if (!isObj(env)) throw refuse('env must be an object of names and values');
    const pairs = Object.entries(env);
    if (pairs.length > MAX_ENV) throw refuse(`env may hold at most ${MAX_ENV} variables`);
    let total = 0;
    for (const [name, value] of pairs) {
        if (!ENV_NAME_RE.test(name)) throw refuse(`${JSON.stringify(name.slice(0, 60))} is not a valid variable name`);
        if (ENV_RESERVED.has(name)) throw refuse(`${name} is set by ${ENV_RESERVED.get(name)}`);
        if (typeof value !== 'string') throw refuse(`${name} must be text`);
        if (/[\r\n\0]/.test(value)) throw refuse(`${name} has a line break; a value must be one line`);
        if (Buffer.byteLength(value) > MAX_ENV_VALUE) throw refuse(`${name} is larger than 16 KB`);
        total += Buffer.byteLength(value);
    }
    if (total > MAX_ENV_TOTAL) throw refuse('the variables are larger than 64 KB together');
    return pairs;
}

/** The Secret that holds an app's variables in its namespace. */
const variablesSecret = (namespace, env) => ({
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: VARIABLES, namespace },
    type: 'Opaque',
    data: Object.fromEntries(env.map(([name, value]) => [name, Buffer.from(value).toString('base64')])),
});
const variablesFrom = [{ secretRef: { name: VARIABLES } }];

function deploymentSpec(spec, where, containerPort) {
    onlyKeys(spec, ['replicas', 'revisionHistoryLimit', 'selector', 'strategy', 'template', 'minReadySeconds', 'progressDeadlineSeconds'], where);
    const replicas = spec.replicas === undefined ? 1 : spec.replicas;
    if (!Number.isInteger(replicas) || replicas < 1 || replicas > 3) throw refuse(`${where}: replicas must be 1-3 on a runner release`);
    if (!isObj(spec.template) || !isObj(spec.template.spec)) throw refuse(`${where} has no pod template`);
    onlyKeys(spec.template, ['metadata', 'spec'], `${where} template`);
    const tm = spec.template.metadata;
    if (tm !== undefined) {
        if (!isObj(tm)) throw refuse(`${where}: the template metadata must be an object`);
        onlyKeys(tm, ['labels', 'annotations'], `${where} template`);
        stringMap(tm.labels, `${where} template labels`);
        stringMap(tm.annotations, `${where} template annotations`);
    }
    const pod = spec.template.spec;
    onlyKeys(pod, ['serviceAccountName', 'automountServiceAccountToken', 'securityContext', 'containers', 'volumes', 'terminationGracePeriodSeconds', 'enableServiceLinks'], `${where} pod`);
    if (pod.securityContext !== undefined && !isObj(pod.securityContext)) throw refuse(`${where}: the pod securityContext must be an object`);
    if (!Array.isArray(pod.containers) || pod.containers.length !== 1 || !isObj(pod.containers[0])) {
        throw refuse(`${where} must run exactly one container: the image the runner builds`);
    }
    if (pod.volumes !== undefined && !(Array.isArray(pod.volumes) && pod.volumes.every((v) => isObj(v) && Object.keys(v).every((k) => k === 'name' || k === 'emptyDir')))) {
        throw refuse(`${where}: only emptyDir volumes are allowed`);
    }
    const c = pod.containers[0];
    onlyKeys(c, ['name', 'image', 'imagePullPolicy', 'ports', 'env', 'resources', 'securityContext', 'startupProbe', 'readinessProbe', 'livenessProbe', 'volumeMounts'], `${where} container`);
    for (const probe of ['startupProbe', 'readinessProbe', 'livenessProbe']) {
        if (c[probe] !== undefined && (!isObj(c[probe]) || c[probe].exec !== undefined)) throw refuse(`${where}: ${probe} may check HTTP, TCP or gRPC, not run a command`);
    }
    const sc = c.securityContext;
    if (sc !== undefined && !isObj(sc)) throw refuse(`${where}: the container securityContext must be an object`);
    if (sc && sc.privileged === true) throw refuse(`${where}: privileged containers are not allowed`);
    const add = sc && isObj(sc.capabilities) ? sc.capabilities.add : undefined;
    if (add !== undefined && !(Array.isArray(add) && add.every((x) => x === 'NET_BIND_SERVICE'))) throw refuse(`${where}: only NET_BIND_SERVICE may be added to the capabilities`);
    // what runs is the runner's decision: the image it built (set in plan.list), from the node's store, told its port
    if (!c.name) c.name = 'app';
    c.imagePullPolicy = 'IfNotPresent';
    c.env = [{ name: 'PORT', value: String(containerPort) }];
    return spec;
}

function serviceSpec(spec, where) {
    onlyKeys(spec, ['type', 'selector', 'ports', 'sessionAffinity'], where);
    if (spec.type !== undefined && spec.type !== 'ClusterIP') throw refuse(`${where}: only a ClusterIP Service is allowed; the runner forwards a port to it`);
    if (!isObj(spec.selector)) throw refuse(`${where} needs a selector`);
    if (!Array.isArray(spec.ports) || spec.ports.length < 1 || spec.ports.length > 5) throw refuse(`${where} needs 1-5 ports`);
    for (const port of spec.ports) {
        if (!isObj(port)) throw refuse(`${where}: each port must be an object`);
        onlyKeys(port, ['name', 'port', 'targetPort', 'protocol', 'appProtocol'], `${where} port`);
        if (!Number.isInteger(port.port) || port.port < 1 || port.port > 65535) throw refuse(`${where}: invalid port`);
    }
    return spec;
}

/** The runner's own objects in a release namespace: restricted Pod Security, a quota, and per-container limits. */
function namespaceObjects(namespace) {
    const metadata = { name: 'orbitron-limits', namespace };
    return [
        {
            apiVersion: 'v1',
            kind: 'Namespace',
            metadata: {
                name: namespace,
                labels: {
                    'pod-security.kubernetes.io/enforce': 'restricted',
                    'pod-security.kubernetes.io/enforce-version': 'latest',
                    'app.kubernetes.io/managed-by': 'orbitron-runner',
                },
            },
        },
        {
            apiVersion: 'v1',
            kind: 'ResourceQuota',
            metadata,
            spec: { hard: { pods: '10', 'limits.cpu': '8', 'limits.memory': '8Gi', persistentvolumeclaims: '0', 'services.loadbalancers': '0', 'services.nodeports': '0' } },
        },
        {
            apiVersion: 'v1',
            kind: 'LimitRange',
            metadata,
            spec: { limits: [{ type: 'Container', max: { cpu: '4', memory: '2Gi' }, default: { cpu: '500m', memory: '512Mi' }, defaultRequest: { cpu: '100m', memory: '128Mi' } }] },
        },
    ];
}

/**
 * Checks a release's Kubernetes objects (the generated manifests, sent by the API) and returns what the runner
 * applies. They are held to an allow-list: namespaced kinds only; one Deployment running exactly one container whose
 * image, pull policy and environment the runner sets; probes that cannot run a command; emptyDir volumes; one
 * ClusterIP Service. Everything goes into orbitron-<id>, which the runner creates with the restricted Pod Security
 * Standard enforced and a quota, so the cluster itself rejects what this check does not catch.
 */
function kubePlan(manifests, id, containerPort) {
    if (!Array.isArray(manifests) || manifests.length < 2 || manifests.length > 12) throw refuse('manifests must be 2-12 Kubernetes objects');
    if (Buffer.byteLength(JSON.stringify(manifests)) > MAX_MANIFEST_BYTES) throw refuse('manifests are larger than 256 KB');
    if (id.length > 54) throw refuse('the deployment id is too long for a Kubernetes namespace');
    const namespace = `orbitron-${id}`;
    const objects = [];
    const accounts = new Set(['default']);
    const scalers = [];
    let deployment = null;
    let service = null;
    manifests.forEach((m, i) => {
        if (!isObj(m)) throw refuse(`manifest ${i + 1} is not an object`);
        const kind = KUBE_KINDS.get(`${m.apiVersion}/${m.kind}`);
        if (!kind) throw refuse(`${String(m.kind || 'an object').slice(0, 60)} (${String(m.apiVersion).slice(0, 60)}) is not allowed in a runner release`);
        if (kind === 'namespace') return;
        onlyKeys(m, kind === 'serviceaccount' ? ['apiVersion', 'kind', 'metadata', 'automountServiceAccountToken'] : ['apiVersion', 'kind', 'metadata', 'spec'], m.kind);
        if (!isObj(m.metadata) || !KUBE_NAME_RE.test(String(m.metadata.name))) throw refuse(`${m.kind} needs a valid metadata.name`);
        const where = `${m.kind} ${m.metadata.name}`;
        const o = {
            apiVersion: m.apiVersion,
            kind: m.kind,
            metadata: { name: m.metadata.name, namespace, labels: stringMap(m.metadata.labels, `${where} labels`), annotations: stringMap(m.metadata.annotations, `${where} annotations`) },
        };
        if (kind === 'serviceaccount') {
            if (m.automountServiceAccountToken !== undefined && typeof m.automountServiceAccountToken !== 'boolean') throw refuse(`${where}: automountServiceAccountToken must be true or false`);
            o.automountServiceAccountToken = m.automountServiceAccountToken === true;
            accounts.add(o.metadata.name);
        } else {
            if (!isObj(m.spec)) throw refuse(`${where} has no spec`);
            if (kind === 'deployment') {
                if (deployment) throw refuse('a runner release has one Deployment');
                o.spec = deploymentSpec(m.spec, where, containerPort);
                deployment = o;
            } else if (kind === 'service') {
                if (service) throw refuse('a runner release has one Service');
                o.spec = serviceSpec(m.spec, where);
                service = o;
            } else {
                const keys = {
                    hpa: ['scaleTargetRef', 'minReplicas', 'maxReplicas', 'metrics', 'behavior'],
                    pdb: ['minAvailable', 'maxUnavailable', 'selector', 'unhealthyPodEvictionPolicy'],
                    networkpolicy: ['podSelector', 'policyTypes', 'ingress', 'egress'],
                }[kind];
                onlyKeys(m.spec, keys, where);
                if (kind === 'hpa') scalers.push(o);
                o.spec = m.spec;
            }
        }
        objects.push(o);
    });
    if (!deployment || !service) throw refuse('a runner release needs one Deployment and one Service');
    const account = deployment.spec.template.spec.serviceAccountName;
    if (account !== undefined && !accounts.has(account)) throw refuse(`the Deployment runs as ServiceAccount ${String(account).slice(0, 63)}, which the manifests do not define`);
    for (const h of scalers) {
        const ref = h.spec.scaleTargetRef;
        if (!isObj(ref) || ref.kind !== 'Deployment' || ref.name !== deployment.metadata.name) throw refuse(`${h.kind} ${h.metadata.name} must scale the Deployment ${deployment.metadata.name}`);
    }
    const port = service.spec.ports.find((x) => x.name === 'http') || service.spec.ports[0];
    const container = deployment.spec.template.spec.containers[0];
    return {
        namespace,
        deployment: deployment.metadata.name,
        service: service.metadata.name,
        servicePort: port.port,
        count: objects.length,
        /** the List to apply: the runner's namespace, quota and limits first, then the release running `image` */
        list(image, env, version) {
            container.image = image;
            if (!env) return { apiVersion: 'v1', kind: 'List', items: [...namespaceObjects(namespace), ...objects] };
            // the annotation changes with the values, so pods that already run are replaced when only a variable changed
            const { template } = deployment.spec;
            container.envFrom = variablesFrom;
            template.metadata = { ...template.metadata, annotations: { ...(template.metadata || {}).annotations, [VARIABLES_VERSION]: version } };
            return { apiVersion: 'v1', kind: 'List', items: [...namespaceObjects(namespace), variablesSecret(namespace, env), ...objects] };
        },
    };
}

const MEMORY_UNITS = { '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4 };
const memoryBytes = (q) => { const m = /^(\d+(?:\.\d+)?)(k|M|G|T|Ki|Mi|Gi|Ti)?$/.exec(String(q ?? '')); return m ? Math.round(Number(m[1]) * MEMORY_UNITS[m[2] || '']) : 0; };
const nanoCpus = (q) => { const m = /^(\d+(?:\.\d+)?)(m)?$/.exec(String(q ?? '')); return m ? Math.round(Number(m[1]) * (m[2] ? 1e6 : 1e9)) : 0; };

function localstackOverride(endpoint, region) {
    const services = ['apigateway', 'cloudformation', 'cloudwatch', 'dynamodb', 'ec2', 'ecr', 'events', 'iam', 'kinesis', 'kms', 'lambda', 'logs', 'route53', 's3', 'secretsmanager', 'sns', 'sqs', 'ssm', 'sts'];
    return `# generated by the Orbitron runner - do not edit
provider "aws" {
  region                      = "${region}"
  access_key                  = "test"
  secret_key                  = "test"
  skip_credentials_validation = true
  skip_metadata_api_check     = true
  skip_requesting_account_id  = true
  s3_use_path_style           = true
  endpoints {
${services.map((x) => `    ${x} = "${endpoint}"`).join('\n')}
  }
}
`;
}

function createRunner({
    token,
    dockerBin = 'docker',
    scannerImage = process.env.SCANNER_IMAGE || 'orbitron-scanner:latest',
    scanTimeoutMs = 180000,
    provisionTimeoutMs = 600000,
    // Provisioning is OFF unless the runner itself is told so; the API cannot turn it on.
    // `localstack`, `aws` (real accounts, with the short-lived credentials of each request) or both, separated by a comma.
    provision = (process.env.RUNNER_PROVISION || '').split(',').includes('localstack'),
    cloud = (process.env.RUNNER_PROVISION || '').split(',').includes('aws'),
    // below the hour a role session lasts, so a job is stopped in order instead of losing its access half way
    cloudApplyTimeoutMs = 50 * 60000,
    // tests only: a local AWS API instead of the real one
    cloudEndpoint = process.env.CLOUD_AWS_ENDPOINT || '',
    provisionEndpoint = process.env.PROVISION_ENDPOINT || 'http://host.docker.internal:4566',
    provisionNetwork = process.env.PROVISION_NETWORK || 'bridge',
    // Provider mirror: filled by a trusted job from THIS list (never from a request), mounted read-only into jobs.
    mirrorProviders = process.env.MIRROR_PROVIDERS || DEFAULT_MIRROR,
    mirrorEnabled = process.env.RUNNER_MIRROR !== 'off',
    MIRROR_VOLUME = process.env.MIRROR_VOLUME || 'orbitron-tf-mirror',
    // Releases build and run repository code on this Docker host; off unless the runner itself is told so.
    release = process.env.RUNNER_RELEASE === 'on',
    buildTimeoutMs = Number(process.env.BUILD_TIMEOUT_MS) || 900000,
    // Trivy scans a built image from a tmpfs copy of `docker save`; images larger than this are reported NOT RUN.
    imageScanMb = Number(process.env.IMAGE_SCAN_MB) || 2048,
    // Where the runner reaches published container ports (host.docker.internal when the runner itself is a container).
    probeHost = process.env.PROBE_HOST || '127.0.0.1',
    // Host address released apps are published on. 127.0.0.1 keeps them off the network, but then the probe must reach the
    // host's loopback: Docker Desktop's host.docker.internal does, Linux's host-gateway does not.
    releaseBind = /^(\d{1,3}\.){3}\d{1,3}$/.test(process.env.RELEASE_BIND || '') ? process.env.RELEASE_BIND : '0.0.0.0',
    // Kubernetes releases: the same build, then the generated manifests applied to a cluster; off unless the runner is told so
    kubernetes = process.env.RUNNER_KUBERNETES === 'on',
    // a docker volume holding `config`, a kubeconfig readable by uid 10001, mounted read-only into kubectl containers only
    kubeVolume = process.env.KUBE_VOLUME || 'orbitron-kube',
    // the docker network those containers join to reach the API server (`kind` for a kind cluster on this host)
    kubeNetwork = process.env.KUBE_NETWORK || 'bridge',
    // how the cluster gets the image: kind:<cluster> loads it into the nodes, registry:<host[:port]> pushes it there
    kubeImages = process.env.KUBE_IMAGES || 'kind:kind',
    rolloutTimeoutS = Math.min(Math.max(Number(process.env.KUBE_ROLLOUT_TIMEOUT_S) || 180, 30), 900),
    fetchImpl = globalThis.fetch,
}) {
    if (!VOLUME_RE.test(MIRROR_VOLUME)) throw new Error('MIRROR_VOLUME is not a valid volume name');
    const mirrorItems = mirrorProviders.split(';').map((x) => x.trim()).filter(Boolean);
    if (mirrorEnabled && (mirrorItems.length === 0 || !mirrorItems.every((x) => MIRROR_ITEM_RE.test(x)))) {
        throw new Error('MIRROR_PROVIDERS must look like "hashicorp/aws=~> 5.0;hashicorp/random=~> 3.0"');
    }
    if (!token || token.length < 16) throw new Error('RUNNER_TOKEN must be set (at least 16 characters)');
    if (kubernetes) {
        if (!VOLUME_RE.test(kubeVolume)) throw new Error('KUBE_VOLUME is not a valid volume name');
        if (!NETWORK_RE.test(kubeNetwork)) throw new Error('KUBE_NETWORK is not a valid network name');
        if (!KUBE_IMAGES_RE.test(kubeImages)) throw new Error('KUBE_IMAGES must be kind:<cluster> or registry:<host[:port]>');
    }
    const [imagesMode, imagesTarget] = [kubeImages.slice(0, kubeImages.indexOf(':')), kubeImages.slice(kubeImages.indexOf(':') + 1)];
    const tokenBuf = Buffer.from(token);

    const docker = (args) => new Promise((resolve, reject) => {
        execFile(dockerBin, args, { timeout: 60000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
            if (err) return reject(new Error(String(stderr || err.message).split('\n')[0].slice(0, 200)));
            resolve({ stdout, stderr });
        });
    });

    const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
    const needName = (name) => { if (!NAME_RE.test(String(name))) throw bad('Invalid container name'); return name; };

    const authorized = (req) => {
        const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
        if (!m) return false;
        const given = Buffer.from(m[1]);
        return given.length === tokenBuf.length && crypto.timingSafeEqual(given, tokenBuf);
    };

    const readJson = (req, limit = MAX_BODY) => new Promise((resolve, reject) => {
        let size = 0; let tooBig = false; const chunks = [];
        req.on('data', (c) => { size += c.length; if (size > limit) tooBig = true; else chunks.push(c); });
        req.on('end', () => { if (tooBig) return reject(bad('Body too large')); try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch { reject(bad('Invalid JSON')); } });
        req.on('error', reject);
    });


    /**
     * One scanner tool in an ephemeral container: artifacts are streamed in as a tar on stdin, nothing from the
     * caller is a docker flag. No network except `validate` (provider download), read-only root, tmpfs workdir,
     * all capabilities dropped, non-root, memory/cpu/pid limits, no env, no pulls, removed afterwards.
     */
    /**
     * Streams `files` into a fresh container as a tar on stdin and collects its output. `argsFor(name)` is built by us only.
     * `files` may instead be a function returning a child process whose stdout is the stream (e.g. `docker save`).
     */
    const runJob = (files, argsFor, timeoutMs, ctx, { env = {}, graceful = false } = {}) => new Promise((resolve) => {
        const feed = typeof files === 'function' ? files : null;
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitron-job-'));
        const finish = (r) => { fs.rm(dir, { recursive: true, force: true }, () => {}); resolve(r); };
        try {
            for (const f of feed ? [] : files) {
                const target = path.join(dir, f.name);
                if (!target.startsWith(dir + path.sep)) continue;
                fs.mkdirSync(path.dirname(target), { recursive: true });
                fs.writeFileSync(target, f.content);
            }
        } catch (e) { return finish({ available: false, code: 1, stdout: '', stderr: `could not stage artifacts: ${e.message}`, timedOut: false }); }
        const name = `orbitron-job-${crypto.randomBytes(8).toString('hex')}`;
        const args = argsFor(name);
        const tar = feed ? feed() : spawn('tar', ['-c', '-C', dir, '.'], { stdio: ['ignore', 'pipe', 'ignore'] });
        tar.on('error', () => {});
        const job = spawn(dockerBin, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } });
        let stdout = '', stderr = '', timedOut = false, done = false;
        const cap = (cur, chunk) => (cur.length < SCAN_MAX_OUT ? cur + chunk.toString() : cur);
        job.stdout.on('data', (c) => { stdout = cap(stdout, c); });
        job.stderr.on('data', (c) => { stderr = cap(stderr, c); });
        tar.stdout.pipe(job.stdin);
        job.stdin.on('error', () => {});
        const timer = setTimeout(() => {
            timedOut = true;
            // a graceful job gets time to write its state; its own exit ends the wait
            if (graceful) { execFile(dockerBin, ['stop', '-t', '600', name], () => {}); return; }
            execFile(dockerBin, ['rm', '-f', name], () => {}); job.kill('SIGKILL'); end(137);
        }, timeoutMs);
        // the caller went away (timeout, restart): stop the job instead of leaving it running with the lock held
        if (ctx && !graceful) ctx.onAbort(() => { if (!done) { execFile(dockerBin, ['rm', '-f', name], () => {}); job.kill('SIGKILL'); end(137); } });
        const end = (code, spawnErr) => {
            if (done) return; done = true; clearTimeout(timer);
            if (spawnErr) return finish({ available: false, code: 1, stdout: '', stderr: String(spawnErr.message).slice(0, 300), timedOut: false });
            if (/Unable to find image|No such image|pull access denied/i.test(stderr)) {
                return finish({ available: false, code: code ?? 1, stdout: '', stderr: `scanner image ${scannerImage} not found - build it: docker compose --profile live build scanner`, timedOut: false });
            }
            finish({ available: true, code: typeof code === 'number' ? code : 1, stdout, stderr: stderr.slice(0, 4000), timedOut });
        };
        job.on('error', (e) => end(null, e));
        job.on('close', (code) => end(code));
    });

    // The workdir is a tmpfs (counts against the memory limit, so it stays bounded). Jobs that run `tofu init` need
    // room for provider binaries (hashicorp/aws is ~700 MB unpacked); checkov/hadolint need far less.
    const lockedDown = (workMb) => ['--read-only', '--tmpfs', `/work:rw,exec,size=${workMb}m,uid=10001,gid=10001`, '--tmpfs', '/tmp:rw,size=256m,uid=10001,gid=10001',
        '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '256', '--user', '10001:10001'];

    /** Spawns docker with a hard timeout, keeping the last `keep` bytes of combined output. */
    const dockerLong = (args, timeoutMs, keep = 16000) => new Promise((resolve) => {
        const p = spawn(dockerBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', timedOut = false;
        const add = (c) => { out = (out + c.toString()).slice(-keep); };
        p.stdout.on('data', add); p.stderr.on('data', add);
        const timer = setTimeout(() => { timedOut = true; p.kill('SIGKILL'); }, timeoutMs);
        p.on('error', (e) => { clearTimeout(timer); resolve({ code: 1, out: String(e.message), timedOut }); });
        p.on('close', (code) => { clearTimeout(timer); resolve({ code: timedOut ? 137 : code ?? 1, out, timedOut }); });
    });

    /** Downloads the source archive of `repo@ref` from the fixed host and unpacks it (top directory stripped) into `dir`. */
    const fetchSource = async (host, repo, ref, token, dir) => {
        const source = SOURCE_HOSTS.get(host);
        if (!source) throw Object.assign(new Error('Unknown source host'), { status: 400 });
        const src = source(repo, ref);
        const headers = { 'User-Agent': 'orbitron-runner', ...(token ? src.auth(token) : {}) };
        const res = await fetchImpl(src.url, { headers, redirect: 'follow', signal: AbortSignal.timeout(120000) });
        if (res.status === 401 || res.status === 403 || res.status === 404) throw Object.assign(new Error(`source archive not available (HTTP ${res.status}); private repositories need a token with read access`), { status: 422 });
        if (!res.ok || !res.body) throw Object.assign(new Error(`source download failed (HTTP ${res.status})`), { status: 502 });
        const archive = path.join(dir, '..', `${path.basename(dir)}.tar.gz`);
        const outFile = fs.createWriteStream(archive);
        let size = 0;
        try {
            for await (const chunk of res.body) {
                size += chunk.length;
                if (size > MAX_SOURCE_BYTES) throw Object.assign(new Error('source archive is larger than 200 MB'), { status: 422 });
                if (!outFile.write(chunk)) await new Promise((r) => outFile.once('drain', r));
            }
        } finally { await new Promise((r) => outFile.end(r)); }
        await new Promise((resolve, reject) => execFile('tar', ['-xzf', archive, '-C', dir, '--strip-components=1', '--no-same-owner'], { timeout: 120000 }, (err, _o, stderr) => {
            fs.rm(archive, { force: true }, () => {});
            if (err) return reject(Object.assign(new Error(`could not unpack the source archive: ${String(stderr || err.message).split('\n')[0]}`), { status: 422 }));
            resolve();
        }));
        return size;
    };

    /**
     * The folder to build: the unpacked source, or a folder in it. Its real path must stay inside the source, so a
     * symbolic link in the repository cannot point the build at the runner's own files.
     */
    /** Adds a file to the downloaded source, and never through a link the repository has there: that could lead anywhere. */
    const addToSource = (ctx, name, content) => {
        try { fs.writeFileSync(path.join(ctx, name), content, { flag: 'wx' }); }
        catch (e) {
            if (e.code !== 'EEXIST') throw e;
            throw Object.assign(new Error(`${name} cannot be written: the repository has a file or a link of that name`), { status: 422 });
        }
    };

    const buildContext = (root, directory) => {
        if (!directory) return root;
        const fail = () => Object.assign(new Error(`the repository has no folder ${directory}`), { status: 422 });
        let real;
        try {
            real = fs.realpathSync(path.join(root, directory));
        } catch {
            throw fail();
        }
        const base = fs.realpathSync(root);
        if (!real.startsWith(base + path.sep) || !fs.statSync(real).isDirectory()) throw fail();
        return real;
    };

    const releaseLocks = new Set();
    /**
     * Builds the repository at `ref` (its own Dockerfile, or the generated one when it has none) and runs it as
     * orbitron-live-<id> on `port`. Build output is returned (tail) so a failed build is explained, not hidden.
     */
    const runRelease = async (b) => {
        if (!release) throw Object.assign(new Error('releases are disabled on this runner (RUNNER_RELEASE=on enables them)'), { status: 403 });
        needName(b.name);
        const id = b.name.slice('orbitron-live-'.length);
        if (typeof b.host !== 'string' || !SOURCE_HOSTS.has(b.host)) throw bad('Unknown source host');
        if (typeof b.repo !== 'string' || !REPO_RE.test(b.repo) || b.repo.split('/').some((x) => x === '.' || x === '..')) throw bad('Invalid repo');
        if (typeof b.ref !== 'string' || !REF_RE.test(b.ref) || b.ref.includes('..')) throw bad('Invalid ref');
        if (typeof b.tag !== 'string' || !TAG_RE.test(b.tag)) throw bad('Invalid tag');
        if (b.directory !== undefined && (typeof b.directory !== 'string' || !DIR_RE.test(b.directory) || b.directory.split('/').some((x) => x === '.' || x === '..'))) throw bad('Invalid directory');
        if (b.token !== undefined && (typeof b.token !== 'string' || b.token.length > 512 || /\s/.test(b.token))) throw bad('Invalid token');
        if (b.dockerfile !== undefined && (typeof b.dockerfile !== 'string' || Buffer.byteLength(b.dockerfile) > MAX_DOCKERFILE)) throw bad('Invalid dockerfile');
        if (b.dockerignore !== undefined && (typeof b.dockerignore !== 'string' || Buffer.byteLength(b.dockerignore) > MAX_DOCKERFILE)) throw bad('Invalid dockerignore');
        const run = checkRun(b);
        if (b.platform !== undefined && b.platform !== 'docker' && b.platform !== 'kubernetes') throw bad('Invalid platform');
        let plan = null;
        if (b.platform === 'kubernetes') {
            await needKube();
            plan = kubePlan(b.manifests, id, run.containerPort);
        }
        if (releaseLocks.has(id)) throw Object.assign(new Error('a release is already running for this deployment'), { status: 409 });
        releaseLocks.add(id);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitron-src-'));
        const started = Date.now();
        try {
            const bytes = await fetchSource(b.host, b.repo, b.ref, b.token, dir);
            const ctx = buildContext(dir, b.directory);
            const hasOwn = fs.existsSync(path.join(ctx, 'Dockerfile'));
            if (!hasOwn && !b.dockerfile) throw Object.assign(new Error('the repository has no Dockerfile and none was supplied'), { status: 422 });
            if (!hasOwn) addToSource(ctx, 'Dockerfile', b.dockerfile);
            if (b.dockerignore) {
                // for a generated Dockerfile, Docker reads Dockerfile.dockerignore in place of the repository's file
                if (!fs.existsSync(path.join(ctx, '.dockerignore'))) addToSource(ctx, '.dockerignore', b.dockerignore);
                else if (!hasOwn) addToSource(ctx, 'Dockerfile.dockerignore', b.dockerignore);
            }
            const image = `orbitron-app-${id}:${b.tag}`;
            const build = await withSecretFiles(run.env, (secrets) => dockerLong(['build', '--label', `orbitron.release=${b.name}`, '-t', image, ...secrets,
                // BuildKit leaves secrets out of its cache key; the generated Dockerfile declares this argument before it builds
                ...(secrets.length && !hasOwn ? ['--build-arg', `ORBITRON_VARIABLES=${envVersion(run.env)}`] : []), ctx], buildTimeoutMs));
            const buildSeconds = Math.round((Date.now() - started) / 1000);
            const base = { image, dockerfile: hasOwn ? 'repository' : 'generated', sourceBytes: bytes, buildSeconds, platform: plan ? 'kubernetes' : 'docker' };
            if (build.code !== 0) return { ...base, ok: false, stage: 'build', timedOut: build.timedOut, log: build.out.slice(-6000) };
            // reported, never blocking: the approver sees the image's known vulnerabilities (or that the scan did not run)
            const scanStarted = Date.now();
            const s = await scanImage(image);
            base.imageScan = { available: s.available, code: s.code, stdout: s.stdout, stderr: s.stderr.slice(0, 1000), timedOut: s.timedOut, ms: Date.now() - scanStarted };
            if (plan) {
                const k = await kubeRelease(b.name, image, plan, run);
                const { log, ...rest } = k;
                return { ...base, ...rest, namespace: plan.namespace, objects: plan.count, log: k.ok ? `${log}\n${build.out.slice(-2000)}` : log };
            }
            await startContainer(b.name, image, run);
            return { ...base, ok: true, stage: 'run', log: build.out.slice(-3000) };
        } finally {
            releaseLocks.delete(id);
            fs.rm(dir, { recursive: true, force: true }, () => {});
        }
    };

    const checkRun = (b) => {
        if (!Number.isInteger(b.port) || b.port < PORT_MIN || b.port > PORT_MAX) throw bad(`Port must be ${PORT_MIN}-${PORT_MAX}`);
        if (!Number.isInteger(b.containerPort) || b.containerPort < 1 || b.containerPort > 65535) throw bad('Invalid containerPort');
        const memoryMb = b.memoryMb === undefined ? 512 : b.memoryMb;
        const cpus = b.cpus === undefined ? 1 : b.cpus;
        if (!Number.isInteger(memoryMb) || memoryMb < 64 || memoryMb > MAX_MEMORY_MB) throw bad(`memoryMb must be 64-${MAX_MEMORY_MB}`);
        if (typeof cpus !== 'number' || !(cpus >= 0.1 && cpus <= MAX_CPUS)) throw bad(`cpus must be 0.1-${MAX_CPUS}`);
        return { port: b.port, containerPort: b.containerPort, memoryMb, cpus, env: checkEnv(b.env) };
    };

    /** Changes when a variable does and says nothing about the values without the runner's token. */
    const envVersion = (env) => crypto.createHmac('sha256', tokenBuf).update(JSON.stringify([...env].sort(([a], [b]) => (a < b ? -1 : 1)))).digest('hex').slice(0, 16);

    /** Runs `fn` with a directory only this process's user can read, and removes it whatever happens. */
    const withPrivateDir = async (fn) => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbitron-env-'));
        try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    };
    /** docker flags that give a container its variables; a flag with a value would show it in the host's process list. */
    const withEnvFile = (env, fn) => (env && env.length ? withPrivateDir((dir) => {
        const file = path.join(dir, 'env');
        fs.writeFileSync(file, env.map(([name, value]) => `${name}=${value}\n`).join(''), { mode: 0o600 });
        return fn(['--env-file', file]);
    }) : fn([]));
    /** docker flags that let a build step mount each variable as a secret; BuildKit keeps them out of the image. */
    const withSecretFiles = (env, fn) => (env && env.length ? withPrivateDir((dir) => fn(env.flatMap(([name, value]) => {
        const file = path.join(dir, name);
        fs.writeFileSync(file, value, { mode: 0o600 });
        return ['--secret', `id=${name},src=${file}`];
    }))) : fn([]));

    /** Replaces orbitron-live-<id> with a container of `image`: limits, no new privileges, fewer capabilities, no restart loop. */
    const startContainer = async (name, image, r) => {
        await docker(['rm', '-f', name]).catch(() => {});
        await withEnvFile(r.env, (envFile) => docker(['run', '-d', '--name', name, '--label', `orbitron.release=${name}`, '-p', `${releaseBind}:${r.port}:${r.containerPort}`,
            ...envFile, '-e', `PORT=${r.containerPort}`, '--memory', `${r.memoryMb}m`, '--memory-swap', `${r.memoryMb}m`, '--cpus', String(r.cpus),
            '--pids-limit', '512', '--security-opt', 'no-new-privileges',
            '--cap-drop', 'NET_RAW', '--cap-drop', 'MKNOD', '--cap-drop', 'SYS_CHROOT', '--cap-drop', 'AUDIT_WRITE', '--cap-drop', 'SETFCAP',
            '--restart', 'on-failure:3', '--log-opt', 'max-size=10m', '--log-opt', 'max-file=2', image]));
    };

    const provisionLocks = new Set();
    const volumeExists = (vol) => new Promise((resolve) => execFile(dockerBin, ['volume', 'inspect', vol], (err) => resolve(!err)));

    const fail = (status, msg) => Object.assign(new Error(msg), { status });
    const namespaceOf = (name) => `orbitron-${name.slice('orbitron-live-'.length)}`;
    const kubeMount = ['-v', `${kubeVolume}:/kube:ro`, '-e', 'KUBECONFIG=/kube/config'];
    const clusterImage = (image) => (imagesMode === 'registry' ? `${imagesTarget}/${image}` : image);
    const jobTimeoutMs = (rolloutTimeoutS + 120) * 1000;
    const tail = (text, n = 1500) => String(text || '').trim().slice(-n);

    /** Kubernetes releases are on, and the volume with the kubeconfig exists (docker would make an empty one). */
    const needKube = async () => {
        if (!release || !kubernetes) throw fail(403, 'Kubernetes releases are disabled on this runner (RUNNER_RELEASE=on and RUNNER_KUBERNETES=on enable them)');
        if (!(await volumeExists(kubeVolume))) throw fail(503, `Kubernetes releases need the docker volume ${kubeVolume} with a kubeconfig in it`);
    };

    /**
     * One kubectl job (scanner/kube.sh, arguments built here): the network to the API server, the kubeconfig
     * read-only, otherwise as locked down as a scan. `input` goes to its stdin.
     */
    const kubeJob = (args, input = '', timeoutMs = 90000) => new Promise((resolve) => {
        const name = `orbitron-job-${crypto.randomBytes(8).toString('hex')}`;
        const p = spawn(dockerBin, ['run', '--rm', '-i', '--name', name, '--pull', 'never', '--network', kubeNetwork, ...lockedDown(64), ...kubeMount,
            '--memory', '256m', '--memory-swap', '256m', '--cpus', '1', '--entrypoint', '/usr/local/bin/kube', scannerImage, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '', stderr = '', done = false;
        const cap = (cur, chunk) => (cur.length < SCAN_MAX_OUT ? cur + chunk.toString() : cur);
        p.stdout.on('data', (c) => { stdout = cap(stdout, c); });
        p.stderr.on('data', (c) => { stderr = cap(stderr, c); });
        const end = (code, timedOut, spawnErr) => {
            if (done) return; done = true; clearTimeout(timer);
            if (spawnErr) return resolve({ available: false, code: 1, stdout: '', stderr: String(spawnErr.message).slice(0, 300), timedOut: false });
            if (/Unable to find image|No such image|pull access denied/i.test(stderr)) {
                return resolve({ available: false, code: code ?? 1, stdout: '', stderr: `scanner image ${scannerImage} not found - build it: docker compose --profile live build scanner`, timedOut: false });
            }
            resolve({ available: true, code: typeof code === 'number' ? code : 1, stdout, stderr: stderr.slice(-6000), timedOut });
        };
        const timer = setTimeout(() => { execFile(dockerBin, ['rm', '-f', name], () => {}); p.kill('SIGKILL'); end(137, true); }, timeoutMs);
        p.on('error', (e) => end(null, false, e));
        p.on('close', (code) => end(code, false));
        p.stdin.on('error', () => {});
        p.stdin.end(input);
    });

    /** A kube job that must succeed: its error explains what failed, with the job's own diagnostics. */
    const kube = async (args, what, input = '') => {
        const r = await kubeJob(args, input, jobTimeoutMs);
        if (!r.available) throw fail(503, r.stderr);
        if (r.code !== 0) throw fail(502, `${what} failed${r.timedOut ? ' (timed out)' : ''}: ${tail(r.stderr || r.stdout, 1200)}`);
        return r;
    };

    /** The release as the cluster has it: its one Deployment, its Service and the port forwarded to, and its pods. */
    const kubeDescribe = async (namespace) => {
        const r = await kube(['status', namespace], `reading ${namespace} from the cluster`);
        let items;
        try { items = JSON.parse(r.stdout).items || []; } catch { throw fail(502, 'the cluster did not answer with JSON'); }
        const dep = items.find((x) => x.kind === 'Deployment');
        if (!dep) throw fail(404, `namespace ${namespace} has no Deployment`);
        const svc = items.find((x) => x.kind === 'Service');
        const ports = (svc && svc.spec && svc.spec.ports) || [];
        const port = ports.find((x) => x.name === 'http') || ports[0];
        return { dep, pods: items.filter((x) => x.kind === 'Pod'), deployment: dep.metadata.name, service: svc ? svc.metadata.name : null, servicePort: port ? port.port : null };
    };

    /** `docker <a> | docker <b>` without a shell, keeping the tail of their output. */
    const pipeDocker = (a, b, timeoutMs) => new Promise((resolve) => {
        const src = spawn(dockerBin, a, { stdio: ['ignore', 'pipe', 'pipe'] });
        const dst = spawn(dockerBin, b, { stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '';
        const add = (c) => { out = (out + c.toString()).slice(-4000); };
        src.stderr.on('data', add); dst.stdout.on('data', add); dst.stderr.on('data', add);
        dst.stdin.on('error', () => {});
        src.stdout.pipe(dst.stdin);
        const closed = (p) => new Promise((r) => { p.on('error', (e) => { add(e.message); r(1); }); p.on('close', (code) => r(code ?? 1)); });
        const timer = setTimeout(() => { add(' timed out'); src.kill('SIGKILL'); dst.kill('SIGKILL'); }, timeoutMs);
        Promise.all([closed(src), closed(dst)]).then(([x, y]) => { clearTimeout(timer); resolve({ code: x || y, out }); });
    });

    /** Puts a built image where the cluster's nodes find it: what `kind load docker-image` does, or a push to a registry. */
    const loadImage = async (image) => {
        if (imagesMode === 'registry') {
            const target = clusterImage(image);
            await docker(['tag', image, target]);
            const push = await dockerLong(['push', target], 300000, 3000);
            return push.code === 0 ? { ok: true, where: imagesTarget } : { ok: false, log: `pushing ${target} failed: ${tail(push.out)}` };
        }
        const listed = await docker(['ps', '--filter', `label=io.x-k8s.kind.cluster=${imagesTarget}`, '--format', '{{.Names}}']);
        const nodes = listed.stdout.split('\n').map((x) => x.trim()).filter((x) => NETWORK_RE.test(x));
        if (!nodes.length) return { ok: false, log: `no node of the kind cluster "${imagesTarget}" is running on this Docker host` };
        for (const node of nodes) {
            // the snapshotter is read from containerd's config, as kind does (config v3+ first, then v2)
            const dump = await docker(['exec', node, 'containerd', 'config', 'dump']).catch(() => ({ stdout: '' }));
            const snapshotter = (/\bsnapshotter = ["']([a-z0-9_-]+)["']/.exec(dump.stdout) || [])[1] || 'overlayfs';
            const r = await pipeDocker(['save', image], ['exec', '-i', node, 'ctr', '--namespace=k8s.io', 'images', 'import', '--all-platforms', '--digests', `--snapshotter=${snapshotter}`, '-'], 300000);
            if (r.code !== 0) return { ok: false, log: `loading ${image} into ${node} failed: ${tail(r.out)}` };
        }
        return { ok: true, where: `${nodes.length} node${nodes.length === 1 ? '' : 's'} of kind cluster ${imagesTarget}` };
    };

    /**
     * The release's address: orbitron-live-<id> runs `kubectl port-forward` to the release's Service and publishes it
     * on the release port, so probes, the watcher and "Open the app" work as they do for a container release. Docker
     * restarts it when the forward drops; a new rollout starts a new one.
     */
    const startForwarder = async (name, namespace, deployment, service, servicePort, port) => {
        await docker(['rm', '-f', name]).catch(() => {});
        await docker(['run', '-d', '--name', name, '--label', `orbitron.release=${name}`, '--label', 'orbitron.platform=kubernetes', '--label', `orbitron.deployment=${deployment}`,
            '-p', `${releaseBind}:${port}:8080`, '--network', kubeNetwork, ...kubeMount, '--pull', 'never',
            '--read-only', '--tmpfs', '/tmp:rw,size=32m,uid=10001,gid=10001', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '10001:10001',
            '--memory', '128m', '--memory-swap', '128m', '--cpus', '0.5', '--pids-limit', '64', '--restart', 'always', '--log-opt', 'max-size=1m', '--log-opt', 'max-file=2',
            '--entrypoint', '/usr/local/bin/kubectl', scannerImage, '--namespace', namespace, 'port-forward', '--address', '0.0.0.0', `service/${service}`, `8080:${servicePort}`]);
    };

    /** Loads the image, applies the release and waits for its rollout; the forward starts only once pods are ready. */
    const kubeRelease = async (name, image, plan, { port, env }) => {
        const load = await loadImage(image);
        if (!load.ok) return { ok: false, stage: 'load', log: load.log };
        const t0 = Date.now();
        const r = await kubeJob(['apply', plan.namespace, plan.deployment, String(rolloutTimeoutS)], JSON.stringify(plan.list(clusterImage(image), env, env && envVersion(env))), jobTimeoutMs);
        const rolloutSeconds = Math.round((Date.now() - t0) / 1000);
        if (!r.available) return { ok: false, stage: 'apply', rolloutSeconds, log: r.stderr };
        // 11: applied, but the pods did not become ready; the earlier pods (if any) keep serving behind the old forward
        if (r.code === 11 || r.timedOut) return { ok: false, stage: 'rollout', rolloutSeconds, log: tail(`${r.stdout}\n${r.stderr}`, 6000) };
        if (r.code !== 0) return { ok: false, stage: 'apply', rolloutSeconds, log: tail(r.stderr || r.stdout, 6000) };
        await startForwarder(name, plan.namespace, plan.deployment, plan.service, plan.servicePort, port);
        return { ok: true, stage: 'run', rolloutSeconds, loadedInto: load.where, log: tail(r.stdout, 3000) };
    };

    /** What orbitron-live-<id> is: a container release, or the forward in front of a Kubernetes release. */
    const releaseKind = async (name) => {
        try {
            const out = await docker(['inspect', '--format', '{{index .Config.Labels "orbitron.platform"}}|{{index .Config.Labels "orbitron.deployment"}}', name]);
            const [platform, deployment] = out.stdout.trim().split('|');
            return platform === 'kubernetes' && KUBE_NAME_RE.test(deployment || '') ? { kubernetes: true, deployment } : { kubernetes: false };
        } catch {
            return null;
        }
    };

    /** inspect for a Kubernetes release: the Deployment's pods, shaped like a container's state. */
    const kubeInspect = async (name, forwardRunning) => {
        const namespace = namespaceOf(name);
        let k;
        try {
            k = await kubeDescribe(namespace);
        } catch (e) {
            return { id: '', running: false, startedAt: '', status: `cluster: ${e.message}`.slice(0, 200), memBytes: 0, nanoCpus: 0, image: '', restartCount: 0, exitCode: 0, oomKilled: false, platform: 'kubernetes', namespace };
        }
        const ready = (k.dep.status && k.dep.status.readyReplicas) || 0;
        const desired = k.dep.spec.replicas === undefined ? 1 : k.dep.spec.replicas;
        const spec = ((k.pods[0] || k.dep.spec.template).spec.containers || [])[0] || {};
        const limits = (spec.resources && spec.resources.limits) || {};
        const statuses = k.pods.flatMap((p) => (p.status && p.status.containerStatuses) || []);
        const ended = statuses.map((x) => (x.state && x.state.terminated) || (x.lastState && x.lastState.terminated)).filter(Boolean);
        return {
            id: k.dep.metadata.uid || '',
            running: forwardRunning && ready > 0,
            startedAt: k.dep.metadata.creationTimestamp || '',
            status: `${ready}/${desired} pods ready`,
            memBytes: memoryBytes(limits.memory),
            nanoCpus: nanoCpus(limits.cpu),
            image: ((k.dep.spec.template.spec.containers || [])[0] || {}).image || '',
            restartCount: statuses.reduce((n, x) => n + (x.restartCount || 0), 0),
            exitCode: ended.length ? ended[ended.length - 1].exitCode || 0 : 0,
            oomKilled: ended.some((t) => t.reason === 'OOMKilled'),
            platform: 'kubernetes',
            namespace,
            pods: k.pods.slice(0, 10).map((p) => ({
                name: p.metadata.name,
                phase: (p.status && p.status.phase) || 'Unknown',
                ready: ((p.status && p.status.containerStatuses) || []).every((x) => x.ready),
                restarts: ((p.status && p.status.containerStatuses) || []).reduce((n, x) => n + (x.restartCount || 0), 0),
            })),
        };
    };
    /** The provider mirror (filled by the trusted refresh job) is mounted READ-ONLY into jobs that run `tofu init`. */
    const mirrorMount = async () => (mirrorEnabled && (await volumeExists(MIRROR_VOLUME)) ? ['-v', `${MIRROR_VOLUME}:/mirror:ro`] : []);

    /** One scanner tool: no network except `validate` (provider download), no env. */
    const runScan = async (tool, files, ctx) => {
        const mirror = tool === 'validate' ? await mirrorMount() : [];
        return runJob(files, (name) => ['run', '--rm', '-i', '--name', name, '--pull', 'never',
            '--network', tool === 'validate' ? 'bridge' : 'none', ...lockedDown(tool === 'validate' ? 1536 : 512), ...mirror,
            '--memory', tool === 'validate' ? '3g' : '1g', '--memory-swap', tool === 'validate' ? '3g' : '1g', '--cpus', '2', scannerImage, tool], scanTimeoutMs, ctx);
    };

    /**
     * Trivy on an image this runner just built: `docker save` is streamed into the same locked-down scanner job (no
     * network; the vulnerability DB is baked into the scanner image). The workdir must hold the whole image tar.
     */
    const scanImage = (image) => runJob(() => spawn(dockerBin, ['save', image], { stdio: ['ignore', 'pipe', 'ignore'] }),
        (name) => ['run', '--rm', '-i', '--name', name, '--pull', 'never', '--network', 'none', ...lockedDown(imageScanMb),
            '--memory', `${imageScanMb + 1024}m`, '--memory-swap', `${imageScanMb + 1024}m`, '--cpus', '2', scannerImage, 'trivy-image'],
        scanTimeoutMs);

    /**
     * Trusted job: (re)fills the provider mirror from the runner's own MIRROR_PROVIDERS list. The only job that mounts
     * the mirror read-write; callers send nothing, so they cannot choose what gets mirrored.
     */
    const refreshMirror = async (ctx) => {
        if (!mirrorEnabled) throw Object.assign(new Error('provider mirror is disabled on this runner'), { status: 403 });
        if (provisionLocks.has('__mirror__')) throw Object.assign(new Error('a mirror refresh is already running'), { status: 409 });
        provisionLocks.add('__mirror__');
        try {
            return await runJob([], (name) => ['run', '--rm', '-i', '--name', name, '--pull', 'never', '--network', 'bridge',
                ...lockedDown(512), '-v', `${MIRROR_VOLUME}:/mirror`, '--memory', '2g', '--memory-swap', '2g', '--cpus', '2',
                '-e', `MIRROR_PROVIDERS=${mirrorItems.join(';')}`, '--entrypoint', '/usr/local/bin/mirror', scannerImage], provisionTimeoutMs, ctx);
        } finally { provisionLocks.delete('__mirror__'); }
    };

    /**
     * tofu plan/apply/destroy against LocalStack in an ephemeral job. The emulator endpoint, network, image,
     * credentials (dummy) and volume name are fixed here; state persists in a per-deployment named volume.
     */
    const runProvision = async (action, id, files, region, ctx) => {
        const endpoint = new URL(provisionEndpoint);
        if (!PROVISION_HOSTS.has(endpoint.hostname)) throw bad('PROVISION_ENDPOINT must point at a local emulator host');
        if (provisionLocks.has(id)) throw Object.assign(new Error('another provisioning job is running for this deployment'), { status: 409 });
        provisionLocks.add(id);
        try {
            const vol = `orbitron-prov-${id}`;
            if (action === 'destroy' && !(await volumeExists(vol))) {
                return { available: true, code: 20, stdout: '', stderr: 'no provisioned state found', timedOut: false };
            }
            const artifacts = action === 'destroy' ? [] : [...files.filter((f) => f.name !== 'orbitron_override.tf'), { name: 'orbitron_override.tf', content: localstackOverride(endpoint.origin, region) }];
            // plan only READS existing state (read-only mount) so it reports real drift; with no state yet it gets an empty tmpfs
            const mirror = await mirrorMount();
            const stateMount = action !== 'plan' ? ['-v', `${vol}:/state`]
                : (await volumeExists(vol)) ? ['-v', `${vol}:/state:ro`] : ['--tmpfs', '/state:rw,size=256m,uid=10001,gid=10001'];
            const res = await runJob(artifacts, (name) => ['run', '--rm', '-i', '--name', name, '--pull', 'never',
                '--network', provisionNetwork, ...(endpoint.hostname === 'host.docker.internal' ? ['--add-host', 'host.docker.internal:host-gateway'] : []),
                ...lockedDown(1536), ...stateMount, ...mirror, '--memory', '3g', '--memory-swap', '3g', '--cpus', '2',
                '-e', 'AWS_ACCESS_KEY_ID=test', '-e', 'AWS_SECRET_ACCESS_KEY=test', '-e', `AWS_DEFAULT_REGION=${region}`,
                '--entrypoint', '/usr/local/bin/provision', scannerImage, action], provisionTimeoutMs, ctx);
            if (action === 'destroy' && res.available && res.code === 0) await new Promise((r) => execFile(dockerBin, ['volume', 'rm', '-f', vol], () => r()));
            return res;
        } finally { provisionLocks.delete(id); }
    };

    /** The .tf files of a request, checked. */
    const tfFiles = (input) => {
        if (!Array.isArray(input) || input.length === 0 || input.length > SCAN_MAX_FILES) throw bad(`files must be 1-${SCAN_MAX_FILES}`);
        let total = 0;
        return input.map((f) => {
            const rel = safeRelPath(f && f.name);
            if (!rel || !/\.tf$/i.test(rel) || typeof f.content !== 'string') throw bad('Only valid .tf files are accepted');
            total += Buffer.byteLength(f.content);
            if (Buffer.byteLength(f.content) > SCAN_MAX_FILE || total > SCAN_MAX_TOTAL) throw bad('Artifacts too large');
            return { name: rel, content: f.content };
        });
    };

    /**
     * Plans or applies in a customer's AWS account. The request brings short-lived credentials, passed by name so they show
     * in no process list. An apply is never cut off: neither a caller that went away nor the time limit kills it half way.
     */
    const runCloud = async (b, files, ctx) => {
        const key = `cloud-${b.deployId}`;
        if (provisionLocks.has(key)) throw Object.assign(new Error('another cloud job is running for this deployment'), { status: 409 });
        if (cloudEndpoint && !PROVISION_HOSTS.has(new URL(cloudEndpoint).hostname)) throw bad('CLOUD_AWS_ENDPOINT must point at this machine');
        provisionLocks.add(key);
        try {
            const vol = `orbitron-cloud-${b.deployId}`;
            const dropVolume = () => new Promise((r) => execFile(dockerBin, ['volume', 'rm', '-f', vol], () => r()));
            if (b.action === 'discard') { await dropVolume(); return { available: true, code: 0, stdout: '', stderr: '', timedOut: false }; }
            if (b.action === 'apply' && !(await volumeExists(vol))) return { available: true, code: 21, stdout: '', stderr: 'the approved plan is not here', timedOut: false };
            const env = {
                AWS_ACCESS_KEY_ID: b.credentials.accessKeyId, AWS_SECRET_ACCESS_KEY: b.credentials.secretAccessKey, AWS_SESSION_TOKEN: b.credentials.sessionToken,
                AWS_REGION: b.region, STATE_BUCKET: b.backend.bucket, STATE_KEY: b.backend.key, STATE_REGION: b.backend.region,
                ...(b.action === 'apply' ? { PLAN_DIGEST: b.digest } : {}), ...(cloudEndpoint ? { AWS_ENDPOINT_URL: cloudEndpoint } : {}),
            };
            const mirror = await mirrorMount();
            const apply = b.action === 'apply';
            const res = await runJob(files, (name) => ['run', '--rm', '-i', '--name', name, '--pull', 'never', '--network', 'bridge',
                ...(cloudEndpoint ? ['--add-host', 'host.docker.internal:host-gateway'] : []),
                ...lockedDown(1536), '-v', `${vol}:/state`, ...mirror, '--memory', '3g', '--memory-swap', '3g', '--cpus', '2',
                ...Object.keys(env).flatMap((k) => ['-e', k]), '--entrypoint', '/usr/local/bin/cloud', scannerImage, b.action],
            apply ? cloudApplyTimeoutMs : provisionTimeoutMs, ctx, { env, graceful: apply });
            // a saved plan holds values of the state, so it is kept only while it waits for an approval
            if (apply || res.code !== 0) await dropVolume();
            return res;
        } finally { provisionLocks.delete(key); }
    };

    const routes = {
        'POST /v1/release': async (_q, b) => runRelease(b),
        // what this runner may do; the API cannot change it (the runner's own environment decides)
        'GET /v1/capabilities': async () => ({ release, kubernetes: release && kubernetes, provision, cloud, images: release && kubernetes ? kubeImages : null }),
        // run an image an earlier release built for the same deployment (rollback)
        'POST /v1/run': async (_q, b) => {
            if (!release) throw Object.assign(new Error('releases are disabled on this runner'), { status: 403 });
            needName(b.name);
            const id = b.name.slice('orbitron-live-'.length);
            if (typeof b.image !== 'string' || !IMAGE_RE.test(b.image) || !b.image.startsWith(`orbitron-app-${id}:`)) throw bad('Invalid image');
            const r = checkRun(b);
            if (b.platform !== undefined && b.platform !== 'docker' && b.platform !== 'kubernetes') throw bad('Invalid platform');
            if (b.platform === 'kubernetes') await needKube();
            try { await docker(['image', 'inspect', '--format', '{{.Id}}', b.image]); } catch { throw Object.assign(new Error('image not found on this host'), { status: 404 }); }
            if (b.platform === 'kubernetes') {
                const namespace = namespaceOf(b.name);
                const load = await loadImage(b.image);
                if (!load.ok) throw fail(502, load.log);
                const k = await kubeDescribe(namespace);
                if (!k.service || !k.servicePort) throw fail(422, `namespace ${namespace} has no Service to forward to`);
                if (r.env) {
                    // image and variables change together, so the pods roll out once
                    const container = { name: k.dep.spec.template.spec.containers[0].name, image: clusterImage(b.image), envFrom: variablesFrom };
                    const patch = { spec: { template: { metadata: { annotations: { [VARIABLES_VERSION]: envVersion(r.env) } }, spec: { containers: [container] } } } };
                    await kube(['run', namespace, k.deployment, JSON.stringify(patch), String(rolloutTimeoutS)], `rolling out ${b.image}`, JSON.stringify(variablesSecret(namespace, r.env)));
                } else {
                    await kube(['image', namespace, k.deployment, clusterImage(b.image), String(rolloutTimeoutS)], `rolling out ${b.image}`);
                }
                await startForwarder(b.name, namespace, k.deployment, k.service, k.servicePort, r.port);
                return { ok: true, image: b.image, platform: 'kubernetes' };
            }
            await startContainer(b.name, b.image, r);
            return { ok: true, image: b.image, platform: 'docker' };
        },
        'GET /v1/probe': async (q) => {
            const port = Number(q.get('port'));
            const p = q.get('path') || '/';
            if (!Number.isInteger(port) || port < PORT_MIN || port > PORT_MAX) throw bad(`Port must be ${PORT_MIN}-${PORT_MAX}`);
            if (!PROBE_PATH_RE.test(p) || p.includes('..')) throw bad('Invalid path');
            const t0 = Date.now();
            try {
                const res = await fetchImpl(`http://${probeHost}:${port}${p}`, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
                await res.arrayBuffer().catch(() => undefined);
                return { reachable: true, status: res.status, ms: Date.now() - t0 };
            } catch (e) {
                return { reachable: false, status: null, ms: Date.now() - t0, error: String((e && e.cause && e.cause.code) || (e && e.name) || 'error') };
            }
        },
        'POST /v1/scan': async (_q, b, ctx) => {
            if (!SCAN_TOOLS.has(b.tool)) throw bad('Unknown tool');
            if (!Array.isArray(b.files) || b.files.length === 0 || b.files.length > SCAN_MAX_FILES) throw bad(`files must be 1-${SCAN_MAX_FILES}`);
            let total = 0; const files = [];
            for (const f of b.files) {
                const rel = safeRelPath(f && f.name);
                if (!rel || typeof f.content !== 'string') throw bad('Invalid file entry');
                const bytes = Buffer.byteLength(f.content);
                total += bytes;
                if (bytes > SCAN_MAX_FILE || total > SCAN_MAX_TOTAL) throw bad('Artifacts too large');
                files.push({ name: rel, content: f.content });
            }
            return runScan(b.tool, files, ctx);
        },
        'POST /v1/provision': async (_q, b, ctx) => {
            if (!provision) throw Object.assign(new Error('provisioning is disabled on this runner'), { status: 403 });
            if (!PROVISION_ACTIONS.has(b.action)) throw bad('Unknown action');
            if (typeof b.deployId !== 'string' || !ID_RE.test(b.deployId)) throw bad('Invalid deployId');
            if ((b.action === 'apply' || b.action === 'destroy') && b.approved !== true) throw bad('apply/destroy require approved=true');
            const region = b.region === undefined ? 'us-east-1' : b.region;
            if (typeof region !== 'string' || !REGION_RE.test(region)) throw bad('Invalid region');
            const files = b.action === 'destroy' ? [] : tfFiles(b.files);
            return runProvision(b.action, b.deployId, files, region, ctx);
        },
        'POST /v1/cloud': async (_q, b, ctx) => {
            if (!cloud) throw Object.assign(new Error('real accounts are disabled on this runner'), { status: 403 });
            if (!CLOUD_ACTIONS.has(b.action)) throw bad('Unknown action');
            if (typeof b.deployId !== 'string' || !ID_RE.test(b.deployId)) throw bad('Invalid deployId');
            if (b.action === 'discard') return runCloud(b, [], ctx);
            const matches = (re, v) => typeof v === 'string' && re.test(v);
            if (!matches(REGION_RE, b.region)) throw bad('Invalid region');
            const s = b.backend || {}, c = b.credentials || {};
            if (!matches(BUCKET_RE, s.bucket) || !matches(STATE_KEY_RE, s.key) || !matches(REGION_RE, s.region)) throw bad('Invalid state location');
            if (![c.accessKeyId, c.secretAccessKey, c.sessionToken].every((v) => matches(CREDENTIAL_RE, v))) throw bad('Short-lived credentials are required');
            if (b.action === 'apply') {
                if (b.approved !== true) throw bad('apply requires approved=true');
                if (!matches(DIGEST_RE, b.digest)) throw bad('apply requires the digest of the approved plan');
                return runCloud(b, [], ctx);
            }
            return runCloud(b, tfFiles(b.files), ctx);
        },
        'POST /v1/mirror/refresh': async (_q, _b, ctx) => refreshMirror(ctx),
        'POST /v1/remove': async (_q, b) => {
            needName(b.name);
            const found = await releaseKind(b.name);
            const onCluster = b.platform === 'kubernetes' || Boolean(found && found.kubernetes);
            await docker(['rm', '-f', b.name]).catch(() => {});
            // a Kubernetes release: stopping scales it to 0 (it can start again), removing deletes its namespace
            let namespace;
            if (onCluster && release && kubernetes) {
                const ns = namespaceOf(b.name);
                if (b.images === true) {
                    const r = await kubeJob(['delete', ns]);
                    namespace = r.available && r.code === 0 ? 'deleted' : `kept: ${tail(r.stderr, 200)}`;
                } else {
                    const deployment = found && found.kubernetes ? found.deployment : await kubeDescribe(ns).then((k) => k.deployment, () => null);
                    const r = deployment ? await kubeJob(['stop', ns, deployment]) : null;
                    namespace = r && r.available && r.code === 0 ? 'scaled to 0' : 'kept';
                }
            }
            let images = 0;
            if (b.images === true) {
                const out = await docker(['image', 'ls', '-q', '--filter', `label=orbitron.release=${b.name}`]).catch(() => ({ stdout: '' }));
                const ids = [...new Set(out.stdout.split('\n').map((x) => x.trim()).filter(Boolean))];
                if (ids.length) await docker(['image', 'rm', '-f', ...ids]).catch(() => {});
                images = ids.length;
            }
            return namespace ? { ok: true, images, namespace } : { ok: true, images };
        },
        'POST /v1/restart': async (_q, b) => {
            needName(b.name);
            const found = await releaseKind(b.name);
            if (found && found.kubernetes) {
                await needKube();
                await kube(['restart', namespaceOf(b.name), found.deployment, String(rolloutTimeoutS)], 'restarting the pods');
            }
            // for a Kubernetes release this restarts the forward, which then attaches to the new pods
            await docker(['restart', '-t', '10', b.name]);
            return { ok: true };
        },
        'POST /v1/update': async (_q, b) => {
            needName(b.name);
            const args = ['update'];
            if (b.memoryMb === undefined && b.cpus === undefined) throw bad('Nothing to update');
            if (b.memoryMb !== undefined) {
                if (!Number.isInteger(b.memoryMb) || b.memoryMb < 64 || b.memoryMb > MAX_MEMORY_MB) throw bad(`memoryMb must be 64-${MAX_MEMORY_MB}`);
                args.push(`--memory=${b.memoryMb}m`, `--memory-swap=${b.memoryMb}m`);
            }
            if (b.cpus !== undefined) {
                if (typeof b.cpus !== 'number' || !(b.cpus >= 0.1 && b.cpus <= MAX_CPUS)) throw bad(`cpus must be 0.1-${MAX_CPUS}`);
                args.push(`--cpus=${b.cpus}`);
            }
            const found = await releaseKind(b.name);
            if (found && found.kubernetes) {
                await needKube();
                const memory = b.memoryMb !== undefined ? `${b.memoryMb}Mi` : '-';
                const cpu = b.cpus !== undefined ? String(b.cpus) : '-';
                await kube(['resources', namespaceOf(b.name), found.deployment, memory, cpu, String(rolloutTimeoutS)], 'changing the container limits');
                await docker(['restart', '-t', '2', b.name]);
                return { ok: true };
            }
            await docker([...args, b.name]);
            return { ok: true };
        },
        'GET /v1/inspect': async (q) => {
            const name = needName(q.get('name'));
            let out;
            try {
                out = await docker(['inspect', '--format', '{{.Id}}|{{.State.Running}}|{{.State.StartedAt}}|{{.State.Status}}|{{.HostConfig.Memory}}|{{.HostConfig.NanoCpus}}|{{.Config.Image}}|{{.RestartCount}}|{{.State.ExitCode}}|{{.State.OOMKilled}}|{{index .Config.Labels "orbitron.platform"}}', name]);
            } catch { throw Object.assign(new Error('not found'), { status: 404 }); }
            const [id, running, startedAt, status, mem, nano, image, restarts, exitCode, oom, platform] = out.stdout.trim().split('|');
            if (platform === 'kubernetes' && release && kubernetes) return kubeInspect(name, running === 'true');
            return { id, running: running === 'true', startedAt, status, memBytes: Number(mem) || 0, nanoCpus: Number(nano) || 0, image, restartCount: Number(restarts) || 0, exitCode: Number(exitCode) || 0, oomKilled: oom === 'true' };
        },
        'GET /v1/logs': async (q) => {
            const name = needName(q.get('name'));
            const lines = Math.min(Math.max(parseInt(q.get('tail') || '35', 10) || 35, 1), 200);
            const found = await releaseKind(name);
            if (found && found.kubernetes && release && kubernetes) {
                const r = await kubeJob(['logs', namespaceOf(name), found.deployment, String(lines)]);
                if (!r.available) throw fail(503, r.stderr);
                return { logs: r.stdout.split('\n').map((l) => l.trim()).filter(Boolean).slice(-lines) };
            }
            let out;
            try { out = await docker(['logs', '--tail', String(lines), name]); } catch { throw Object.assign(new Error('not found'), { status: 404 }); }
            return { logs: `${out.stdout}\n${out.stderr}`.split('\n').map((l) => l.trim()).filter(Boolean) };
        },
    };

    /** Fills the mirror only when it does not exist yet (used at start-up); an existing mirror is never touched. */
    const ensureMirror = async () => {
        if (!mirrorEnabled) return { refreshed: false, reason: 'disabled' };
        if (await volumeExists(MIRROR_VOLUME)) return { refreshed: false, reason: 'exists' };
        const r = await refreshMirror({ onAbort: () => {} });
        return { refreshed: r.available && r.code === 0 && !r.timedOut, reason: r.available ? `job exited ${r.code}` : r.stderr, result: r };
    };

    const server = http.createServer(async (req, res) => {
        const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
        try {
            const url = new URL(req.url, 'http://runner');
            if (req.method === 'GET' && url.pathname === '/healthz') return send(200, { status: 'ok' });
            if (!authorized(req)) return send(401, { error: 'unauthorized' });
            const handler = routes[`${req.method} ${url.pathname}`];
            if (!handler) return send(404, { error: 'not found' });
            const body = req.method === 'POST' ? await readJson(req, (url.pathname === '/v1/scan' || url.pathname === '/v1/provision' || url.pathname === '/v1/cloud') ? SCAN_BODY_LIMIT : MAX_BODY) : {};
            const aborts = [];
            res.on('close', () => { if (!res.writableEnded) aborts.forEach((f) => f()); });
            send(200, await handler(url.searchParams, body, { onAbort: (f) => aborts.push(f) }));
        } catch (e) {
            send(e.status || 500, { error: e.message || 'error' });
        }
    });
    server.ensureMirror = ensureMirror;
    return server;
}

module.exports = { createRunner };

if (require.main === module) {
    const port = Number(process.env.RUNNER_PORT || 4600);
    const server = createRunner({ token: process.env.RUNNER_TOKEN || '' });
    server.listen(port, '0.0.0.0', () => {
        console.log(`orbitron-runner listening on :${port}`);
        // Warm the provider mirror in the background on first start (MIRROR_AUTO=off to skip); never blocks or crashes the runner.
        if (process.env.MIRROR_AUTO !== 'off') {
            server.ensureMirror()
                .then((r) => console.log(r.refreshed ? 'provider mirror filled' : `provider mirror not refreshed (${r.reason})`))
                .catch((e) => console.log(`provider mirror refresh failed: ${e.message}`));
        }
    });
}

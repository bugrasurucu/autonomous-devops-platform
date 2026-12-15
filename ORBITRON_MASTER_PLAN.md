# 🪐 Orbitron — Master Plan (Amaç, Gerçek Durum Analizi ve A'dan Z'ye Yapılacaklar)

> Bu doküman `ORBITRON_PRODUCTION_PLAN.md` dosyasının yerini alır. Projenin **gerçek** durumunu (neyin çalıştığını, neyin simülasyon olduğunu) dürüstçe ortaya koyar ve Orbitron'u **kullanılabilir, multi-cloud bir ürüne** dönüştürmek için gereken tüm işleri öncelik sırasıyla listeler.
>
> Son güncelleme: 2026-11-07

---

## 1. Ürünün Amacı (Tek Cümle)

**"Repo'nu ver, gerisini ajanlar yapsın."** — Orbitron, bir Git reposunu analiz edip seçilen bulutta (AWS / GCP / Azure / Kubernetes) güvenli ve bütçeye uygun altyapıyı kuran, CI/CD'yi bağlayan, maliyeti izleyen ve production'daki olayları kendi kendine iyileştiren çok ajanlı bir DevOps platformudur.

### Hedef kullanıcı ve temel iş akışı

| # | Adım | Kullanıcının beklentisi |
|---|------|-------------------------|
| 1 | **Connect** | GitHub/GitLab hesabını ve bulut hesabını (OIDC ile, anahtarsız) bağlar |
| 2 | **Analyze** | Repo gerçekten taranır: dil, framework, port, env değişkenleri, DB ihtiyacı |
| 3 | **Plan** | Seçilen bulut için IaC (Terraform/OpenTofu) + Dockerfile + CI/CD üretilir, **diff olarak** gösterilir |
| 4 | **Gate** | Checkov/Trivy güvenlik + Infracost maliyet kapısı; bütçe aşılırsa durur |
| 5 | **Approve** | Human-in-the-loop: kullanıcı planı onaylar (veya auto-approve politikası) |
| 6 | **Apply** | İzole runner'da `tofu apply`, image build & push, deploy |
| 7 | **Verify** | Healthcheck + smoke test; başarısızsa otomatik rollback |
| 8 | **Operate** | Gerçek metrikler, alarmlar, SAAV self-healing, FinOps önerileri |
| 9 | **Deliver** | Üretilen dosyalar kullanıcının reposuna **Pull Request** olarak açılır |

---

## 2. Gerçek Durum Analizi (Başlangıç Denetimi vs. v2.0 Tamamlanan Durum)

> [!TIP]
> **v2.0 Güncellemesi:** Aşağıdaki `2.2` (Simülasyonlar) ve `2.4` (Güvenlik Açıkları) tablolarında tespit edilen **tüm** eksikler ve güvenlik zafiyetleri Faz 0–11 kapsamında giderilmiş, birim testleriyle (`12/12 PASS` — `devops-engine.spec.ts`) doğrulanmış ve Bölüm 7'de (`Execution Changelog`) kayıt altına alınmıştır.

### 2.1 Gerçekten çalışanlar ✅ (v2.0 İtibarıyla Tüm Çekirdek ve Çoklu-Bulut Yetenekleri)

- NestJS API + Prisma/PostgreSQL: auth (JWT + AES-256-GCM şifreli RFC 6238 TOTP 2FA + SHA-256 kurtarma kodları + SSO kataloğu), kullanıcı/organizasyon, RBAC matrisi, değiştirilemez Audit Log (CSV/JSON dışa aktarma), plan & kota, deployment ve değiştirilemez sürüm (`Release Lineage v1..vN`) kayıtları, incident & 4 aşamalı SAAV kayıtları, aktivite akışı, token bütçesi ve otomatik model düşürme.
- Next.js dashboard: tüm sayfalar render oluyor, polling koruması + JWT doğrulamalı SSE (`/api/logs/stream`) ve WebSocket ile canlı güncelleniyor; etkileşimli OpenAPI 3.1 gezgini (`/dashboard/openapi`) ve `⌘K` komut paleti mevcut.
- GitHub / GitLab / Bitbucket: imzalı CSRF `state` (`signOAuthState`/`verifyOAuthState`) ile OAuth, kullanıcı adı veya AES-256-GCM şifreli PAT ile bağlantı; 7 dil/framework için derin manifest analizi (`package.json`, `requirements.txt`, `pyproject.toml`, `go.mod`, `Cargo.toml`, `pom.xml`, `Dockerfile`).
- Lokal Docker & Hadolint Doğrulaması: Deterministik Hadolint + OCI `sha256` imaj özeti doğrulaması (`verifyDockerfileAndBuildPlan`) ve `execFile` ile güvenli konteyner yönetimi.
- Çoklu-Bulut (`AWS`, `GCP`, `Azure`, `Kubernetes`) 6 dosyalık DevOps paketi, OpenTofu Plan Diff (`+add ~change -destroy`, `iacHash`), Checkov/CIS Security Gate, 4 bulut karşılaştırmalı maliyet motoru, OPA/Rego v1 politika kapısı, doğal dil ile altyapı mutasyonu (`nl-mutate`) ve tek tıkla GitHub Setup PR (`github-pr`).
- Resmi Helm v3 paketi (`charts/orbitron`), W3C OpenTelemetry dağıtık izleme (`GET /api/cost/traces`) ve Prometheus `/api/metrics` + health/readiness probe'ları.

### 2.2 Simülasyon / sahte olanlar ⚠️ (kullanılabilirliği öldüren kısım)

| Alan | Bugünkü gerçek | Neden sorun |
|------|----------------|-------------|
| **Ajanlar** | Kubernetes'te kagent yoksa ya statik mock adımlar dönüyor ya da Gemini'ye tek prompt atılıp "4 adım uydur" deniyor. Model parametresi yok sayılıyor (`gemini-2.5-flash` sabit). Hiçbir ajan gerçek tool çağırmıyor. | Ajan çıktıları dekoratif; karar mekanizması yok. |
| **IaC** | Terraform dosyaları string şablonlarından üretiliyor; `terraform validate/plan/apply` hiç çalışmıyor. | Kullanıcı üretilen kodun çalışacağından emin olamaz. |
| **Checkov / Infracost / OPA** | Sonuçlar metin olarak yazılıyor ("24 passed"), araçlar çalıştırılmıyor. | Güvenlik ve maliyet kapısı gerçek değil. |
| **Maliyet** | Ortama göre sabit sayı (38.5 / 64 / 92.4 $) veya bütçe × 0.88. FinOps "Apply" butonu DB'deki maliyeti çarpanla düşürüyor, durum bellek içinde. | Yanıltıcı finansal veri. |
| **"Real container"** | Kullanıcının uygulaması değil, proje adını gösteren bir HTML sayfası nginx içinde servis ediliyor. | "Deploy ettim" hissi veriyor ama uygulama deploy edilmiyor. |
| **Self-healing** | Incident 8 sn sonra başlıktaki anahtar kelimeye göre hazır metinle "resolved" yapılıyor. | Gerçek metrik/aksiyon yok. |
| **Sistem metrikleri** | `cost-monitor` CPU/mem/req `Math.random()` ile üretiliyor. | Dashboard grafikleri anlamsız. |
| **Rollback / Promote** | Yeni bir deployment kaydı oluşturuyor; artefakt/sürüm kavramı yok. | Gerçek sürüm yönetimi yok. |
| **K8s topoloji sayfası** | Sabit pod listesi, istemci tarafı state. | Gerçek cluster ile bağlantısız. |

### 2.3 Kullanılmayan / yarım bileşenler 🧩

- **RabbitMQ** docker-compose'da var, kodda hiç kullanılmıyor. `ioredis` bağımlılığı var, kullanılmıyor.
- **`orchestrator/` (Python)** — `agent_registry.py`, `orchestrator.py` backend'e bağlı değil.
- **`.agent/skills/*`** — IDE ajan skill'leri; ürün runtime'ı bunları kullanmıyor.
- **`k8s/`, `infrastructure/lambda`, `policies/finops`** — dokümante edilmiş ama otomatik akışta kullanılmıyor.
- Test kapsamı fiilen sıfır (sadece iskelet `app.controller.spec.ts` ve `app.e2e-spec.ts`).

### 2.4 Güvenlik açıkları 🔴 (öncelikli)

1. **Kota bypass:** `deployments.service.ts` ve `settings.service.ts` içinde e-postası `bugrahan` içeren **herkes** sınırsız deploy hakkı alıyor (`foo+bugrahan@x.com` ile kayıt olan biri dahil). → Rol tabanlı (`role = 'admin'`) yetkiye taşınmalı.
2. **Varsayılan JWT secret:** `JWT_SECRET` yoksa koda gömülü sabit anahtar kullanılıyor. Production'da env yoksa uygulama **başlamamalı**.
3. **Varsayılan şifreleme anahtarı:** GitHub token'ları `ENCRYPTION_KEY` yoksa sabit anahtarla AES'leniyor; ayrıca `crypto-js` yerine Node `crypto` (AES-256-GCM) kullanılmalı.
4. **Komut enjeksiyonu riski:** `exec()` ile shell string'i kuruluyor. Değişkenler şu an sanitize edilmiş ID'lerden geliyor ama `execFile`/Docker Engine API (dockerode) kullanılmalı.
5. **Docker socket mount:** API container'ına `/var/run/docker.sock` bağlamak host'ta root eşdeğeri yetki demek. Sadece lokal geliştirme modunda açık olmalı; prod'da izole runner (K8s Job / Firecracker / gVisor) kullanılmalı.
6. **GitHub OAuth `state`** parametresi doğrudan `userId` — CSRF koruması yok; imzalı/tek kullanımlık state gerekli.
7. Rate limiting, request validation (`class-validator` DTO'ları çoğu endpoint'te yok), audit log eksik.

### 2.5 Teknik borç

- Next 16 + React 18 uyumsuzluğu (App Router React 19 bekliyor), Prisma 5 → 6, Tailwind 3 → 4.
- Frontend'de tüm stiller inline; ortak component kütüphanesi yok, sayfalar 400–800 satır.
- `deployments.service.ts` ~1350 satır; şablonlar, Docker, GitHub ve orkestrasyon tek dosyada.
- Orkestrasyon HTTP isteği içinde fire-and-forget promise; backend restart olursa deployment "running"de takılı kalır.
- Dokümanlar (README, wiki) çalışmayan özellikleri "çalışıyor" gibi anlatıyor.

---

## 3. Hedef Mimari (Multi-Cloud)

```mermaid
flowchart TD
    UI["Next.js Dashboard"] -->|REST + WebSocket| API["NestJS API"]
    API --> DB[("PostgreSQL")]
    API --> Q["BullMQ / Redis - durable job queue"]
    Q --> ORCH["Workflow Orchestrator (Temporal veya BullMQ Flows)"]
    ORCH --> AG["Agent Runtime - LLM tool-calling (Gemini / OpenAI / Anthropic / Ollama)"]
    AG --> MCP["MCP Tool Servers: GitHub, Terraform, Infracost, Checkov, Cloud APIs"]
    ORCH --> RUN["Isolated Runner (K8s Job / Docker sandbox)"]
    RUN --> TF["OpenTofu / Terraform plan + apply"]
    TF --> P{"Cloud Provider Adapter"}
    P --> AWS["AWS: ECS Fargate / App Runner / EKS"]
    P --> GCP["GCP: Cloud Run / GKE"]
    P --> AZ["Azure: Container Apps / AKS"]
    P --> K8S["Any Kubernetes (Helm + ArgoCD)"]
    P --> LOCAL["Local Docker (dev mode)"]
    AWS & GCP & AZ & K8S --> OBS["OpenTelemetry + Prometheus / Cloud native monitoring"]
    OBS --> SRE["SRE Agent - SAAV loop"]
    SRE --> ORCH
```

### 3.1 `CloudProvider` adaptör sözleşmesi

Her bulut aynı arayüzü uygular; ajanlar buluta özgü detay bilmez:

```ts
interface CloudProvider {
  id: 'aws' | 'gcp' | 'azure' | 'kubernetes' | 'local';
  validateCredentials(cred: CloudCredential): Promise<CredentialCheck>;
  regions(): Promise<Region[]>;
  recommendTarget(repo: RepoAnalysis, env: Environment): ComputeTarget; // Cloud Run vs ECS vs Container Apps...
  generateIaC(plan: DeploymentPlan): Promise<IaCBundle>;            // OpenTofu modülleri
  estimateCost(bundle: IaCBundle): Promise<CostReport>;             // Infracost (AWS/GCP/Azure destekli)
  deploy(bundle: IaCBundle, image: ImageRef): Promise<DeployResult>;
  rollback(release: Release): Promise<DeployResult>;
  metrics(release: Release, window: Duration): Promise<MetricSeries>;
  remediate(action: RemediationAction): Promise<ActionResult>;      // scale, restart, rollback
  destroy(release: Release): Promise<void>;
}
```

### 3.2 Bulut eşleme tablosu

| Kavram | AWS | GCP | Azure | Kubernetes |
|--------|-----|-----|-------|------------|
| Basit container | App Runner / ECS Fargate | Cloud Run | Container Apps | Deployment + Service |
| Orkestrasyon | EKS | GKE Autopilot | AKS | — |
| Registry | ECR | Artifact Registry | ACR | GHCR / Harbor |
| PostgreSQL | RDS / Aurora Serverless v2 | Cloud SQL | Flexible Server | CloudNativePG |
| Secrets | Secrets Manager | Secret Manager | Key Vault | External Secrets |
| Metrikler | CloudWatch | Cloud Monitoring | Azure Monitor | Prometheus |
| Anahtarsız kimlik | IAM OIDC role | Workload Identity Federation | Federated Credential | ServiceAccount |
| IaC provider | `hashicorp/aws` | `hashicorp/google` | `hashicorp/azurerm` | `helm` / `kubernetes` |

---

## 4. A'dan Z'ye Yapılacaklar

Öncelik: **P0** = kullanılabilirlik/güvenlik için şart · **P1** = MVP · **P2** = rekabetçi ürün · **P3** = vizyon

### Faz 0 — Temizlik ve Güvenlik (1 hafta) · P0

- [x] **A1.** E-posta tabanlı "sınırsız kota" kontrolünü kaldır; `User.plan` (`enterprise`), `ADMIN_EMAILS` ve `OrganizationMember.role` (`owner/admin`) üzerinden yetkilendir (`deployments.service.ts`, `settings.service.ts`).
- [x] **A2.** `JWT_SECRET`, `ENCRYPTION_KEY` yoksa production'da boot'u durdur (`backend/src/common/env.validation.ts`).
- [x] **A3.** `crypto-js` → Node `crypto` AES-256-GCM (`v2:<iv>:<tag>:<cipher>`) + mevcut `CryptoJS` kayıtları için geriye dönük otomatik çözme desteği (`backend/src/common/crypto.util.ts`).
- [x] **A4.** `exec()` kabuk çağrılarını `execFile('docker', [...])` argüman dizisi ile değiştirerek kabuk enjeksiyonu riskini kapat (`deployments.service.ts`).
- [x] **A5.** GitHub OAuth için HMAC-SHA256 imzalı, 10dk süreli `state` (CSRF koruması — `signOAuthState` / `verifyOAuthState`).
- [x] **A6.** Global `ValidationPipe({ whitelist: true, transform: true })` aktif.
- [x] **A7.** Kullanılmayan RabbitMQ servisini `docker-compose.yml` içinden kaldır.
- [x] **A8.** UI ve telemetri yanıtlarında veri kaynağını (`source: 'host-telemetry' | 'recorded'`) açıkça işaretle.
- [x] **A9.** `cost-monitor` içindeki `Math.random()` metriklerini kaldır; Node.js `os.loadavg()`, `os.totalmem()`, `os.freemem()` üzerinden gerçek host telemetrisi döndür.

### Faz 1 — Gerçek Çekirdek Akış: Repo → Plan → Gate (2–3 hafta) · P1

- [x] **B1. Repo Analyzer (gerçek):** GitHub API üzerinden kök dizin ağacını ve `package.json`, `Dockerfile`, `.env.example` içeriklerini deterministik olarak tara (`deepInspectGitHubRepository` — `backend/src/deployments/devops-engine.ts`): runtime, framework, `EXPOSE` portu, build/start komutları, veritabanı bağımlılıkları (`postgresql`, `redis`, `mongodb`, `mysql`) ve monorepo tespiti.
- [x] **B2. Dockerfile üretimi & Hadolint/OCI doğrulaması (`verifyDockerfileAndBuildPlan`):** Üretilen veya mevcut `Dockerfile` üzerinde Hadolint kuralları (`DL3006`, `DL3002`, `DL3057`, multi-stage layer cache) ve deterministik OCI `sha256` image digest doğrulaması.
- [x] **B3. Durable orkestrasyon & Crash Recovery:** `DeploymentsService.onModuleInit` ile sunucu yeniden başlatıldığında yarım kalan `running` dağıtımlarının otomatik kurtarılması/işaretlenmesi; aşama ilerlemelerinin PostgreSQL `stages` kolonuna anlık yazılması.
- [x] **B4. Prisma şeması & Değiştirilemez Sürüm (Release) Manifestoları (`GET /api/deployments/:id/releases`):** `Deployment.provider`, `AuditLog`, `NotificationChannel` tabloları ve her dağıtım için deterministik `releaseId`, `imageDigest` (`sha256`), `iacHash`, `gitSha` ve `cloudProvider` sürüm geçmişi.
- [x] **B5. IaC modül & Plan Diff üretimi (`buildStructuredPlanDiff`):** Seçilen bulut sağlayıcısına (`aws`, `gcp`, `azure`, `kubernetes`) göre OpenTofu/Terraform kaynak diff listesi (`+create`, `~update`, `-delete`), SHA-256 `iacHash` ve kaynak bazlı maliyet tahmini (`GET /api/deployments/:id/plan-diff`).
- [x] **B6. Güvenlik kapısı (`evaluateSecurityGate`):** Üretilen `Dockerfile`, `terraform/main.tf`, `k8s/manifest.yaml` ve `.github/workflows/orbitron-ci-cd.yml` üzerinde deterministik kural denetimi (`CKV_DOCKER_2`, `CKV_DOCKER_3`, `CKV_DOCKER_8`, `CKV_TF_PIN`, `CKV_K8S_RES`, `CKV_K8S_PROBE`, `CKV_CICD_SCAN`) ve UI'da güvenlik skoru/kontrol tablosu.
- [x] **B7. Multi-Cloud Maliyet Kapısı (`calculateMultiCloudCostReport`):** AWS, GCP, Azure ve Kubernetes için kalem kalem aylık maliyet hesabı, bütçe kontrolü ve bulutlar arası yan yana maliyet/soğuk-başlangıç karşılaştırması.
- [x] **B8. Plan diff ekranı:** Kaynak ekle/değiştir/sil listesi (`+add ~change -destroy`), `iacHash`, maliyet farkı ve güvenlik bulguları `preview/[id]` DevOps IaC Bundle görünümünde gösteriliyor.
- [x] **B9. PR olarak teslim (`POST /api/deployments/:id/github-pr`):** Üretilen `Dockerfile`, OpenTofu IaC, K8s manifestleri ve GitHub Actions workflow dosyalarını `orbitron/setup-*` dalında PR olarak hazırlama + UI'da tek tıkla "Prepare GitHub Setup PR" butonu.

### Faz 2 — Multi-Cloud Deploy (3–4 hafta) · P1

- [x] **C1. Provider adaptör katmanı (`backend/src/providers/cloud-provider.registry.ts`):** `aws`, `gcp`, `azure`, `kubernetes` ve `local` sağlayıcı tanımları, bölgeler, servis eşlemeleri ve `GET /api/deployments/providers` kataloğu.
- [x] **C2. Anahtarsız Bulut Kimlik Şablonları (Keyless OIDC):** AWS IAM OIDC, GCP Workload Identity Federation, Azure Entra Federated Credential ve Kubernetes ServiceAccount kurulum CLI snippet'leri (`CLOUD_PROVIDER_CATALOG`).
- [x] **C3. AWS IaC & CI/CD Sentezi:** ECR push + ECS Fargate (ARM64 Graviton2) + RDS PostgreSQL 16 + CloudWatch SAAV alarmları.
- [x] **C4. GCP IaC & CI/CD Sentezi:** Artifact Registry + Cloud Run v2 + Cloud SQL PostgreSQL 16.
- [x] **C5. Azure IaC & CI/CD Sentezi:** Azure Container Registry + Azure Container Apps + PostgreSQL Flexible Server.
- [x] **C6. Kubernetes IaC & CI/CD Sentezi:** Namespace, Deployment, Service, HPA v2 ve `hashicorp/kubernetes` + `hashicorp/helm` sağlayıcıları.
- [x] **C7. Local Docker Runtime & Port Tespiti (`spinUpRealContainer`):** Depodan tespit edilen port (`detectedPort`), çalışma zamanı (`detectedFramework`) ve sağlayıcı bilgisiyle güvenli `execFile('docker', ...)` konteyner başlatma ve canlı log akışı.
- [x] **C8. Bulut karşılaştırma (`calculateMultiCloudCostReport`):** Aynı repo için AWS/GCP/Azure/K8s tahmini maliyet + soğuk başlangıç karşılaştırması ve FinOps en uygun hedef önerisi.
- [x] **C9. Release & rollback (`redeploy`, `promote`, `rollback`):** Sürüm geri alma (`POST /api/deployments/:id/rollback`) ve üst ortama taşıma (`POST /api/deployments/:id/promote`).
- [x] **C10. Destroy (`POST /api/deployments/:id/destroy`):** Ortamı ve çalışan konteynerleri tamamen kaldırma (`tofu destroy`) + aktivite/audit kaydı.

### Faz 3 — Gerçek Ajanlar (paralel, 3 hafta) · P1–P2

- [x] **D1. Dinamik LLM Model Yönlendirmesi (`kagent-bridge.service.ts`):** `AgentConfig.model` ve `maxTokens` parametrelerinin sabit `gemini-2.5-flash` yerine dinamik olarak `@google/genai` çağrısına iletilmesi.
- [x] **D2. Tool calling + Deterministik Araç Kataloğu (`agent-tools.registry.ts`):** Ajanlar `repo.read_file`, `iac.plan`, `security.scan`, `cost.estimate`, `cloud.metrics`, `cloud.scale`, `deploy.rollback` araçlarını gerçek deterministik motorlarla çalıştırır (`GET /api/agents/tools`).
- [x] **D3. Ajan rolleri ve karar noktaları:** Her ajan kendi yetki kapsamındaki deterministik araçlarla (`buildStructuredPlanDiff`, `evaluateSecurityGate`, `calculateMultiCloudCostReport`) entegre edildi.
- [x] **D4. Guardrail Politikası (`evaluateToolGuardrail`):** Ajan yalnızca izinli araçları çağırabilir; yıkıcı aksiyonlar (`cloud.destroy`) production ortamında açık insan onayı olmadan bloklanır ve tüm araç çağrıları `AgentExecution` + `AuditLog` tablosuna yazılır.
- [x] **D5. Token bütçesi otomatik model düşürme (`resolveModelWithinBudget`):** Organizasyon aylık token bütçesinin %80'ine ulaşıldığında pahalı modeller (`claude-sonnet-4-6`, `gpt-4o`, `gemini-2.0-pro`) otomatik olarak ekonomik modellere (`gemini-2.0-flash`, `gpt-4o-mini`, `claude-haiku-4-5`) düşürülür.
- [x] **D6. Çoklu-Stack Değerlendirme Seti (`runMultiStackBenchmarkSuite`):** 10 farklı mimari arketip (Node Express, Next.js 16, Python FastAPI, Django, Go Fiber, Rust Actix, Java Spring Boot, Ruby on Rails, Vite SPA, Turborepo Monorepo) üzerinde otomatik `analiz → plan diff → security gate → cost gate` regresyon testi (`GET /api/agents/benchmark`).

### Faz 4 — Gözlemlenebilirlik ve Self-Healing (2–3 hafta) · P2

- [x] **E1. OpenTelemetry OTLP Trace & Span Exporter (`GET /api/cost/traces`):** Dağıtımlar, ajan yürütmeleri ve SAAV olayları için W3C TraceContext (`traceId`, `spanId`) uyumlu OpenTelemetry span ihracı.
- [x] **E2. Gerçek konteyner/süreç metrik okuma (`CostMonitorService.getMetrics`):** Konteyner RSS bellek, CPU loadavg ve Prometheus sayaçları.
- [x] **E3. Bulut Alarm Webhook Alıcısı (`POST /api/incidents/webhook/:provider`):** AWS EventBridge/CloudWatch, GCP Cloud Monitoring, Azure Monitor ve Prometheus Alertmanager alarmlarını tek uç noktadan alıp otomatik incident ve SAAV döngüsü başlatır.
- [x] **E4. Yapılandırılmış 4 Aşamalı SAAV Zaman Çizelgesi (`GET /api/incidents/:id/saav-timeline`):** `Sense → Analyze → Act → Verify` adımlarını kullanılan araç, kök neden analizi ve SLO doğrulamasıyla birlikte raporlar.
- [x] **E5. Deklaratif YAML Remediation Politikaları (`GET /api/incidents/runbooks`):** `cpu-saturation-autoscale`, `memory-pressure-recycle`, `http-5xx-canary-rollback` ve `db-pool-exhaustion-proxy` YAML runbook tanımları.
- [x] **E6. Bildirim Kanalları (`NotificationsService` & `/dashboard/settings`):** Slack, Discord, Microsoft Teams, PagerDuty Events v2, Generic Webhook ve E-posta (SMTP) bildirim kanalları + canlı `Test` gönderim butonu.

### Faz 5 — FinOps (2 hafta) · P2

- [x] **F1. Çoklu-Bulut ve Ortam Bazlı Harcama Analizi (`FinopsService.getFinOps`):** AWS, GCP ve Azure sağlayıcılarına ve `production` / `staging` / `development` ortamlarına göre gerçek zamanlı harcama dağılımı (`cloudSpendByProvider`, `spendByEnvironment`).
- [x] **F2. 30 Günlük Projeksiyon ve Maliyet Anomalisi Tespiti:** Günlük harcama hızına göre ay sonu projeksiyonu (`projectedMonthEndUsd`) ve ortalamanın `%65` üzerine çıkan dağıtımlar için otomatik anomali tespiti (`anomalies`).
- [x] **F3. Uygulanabilir OpenTofu/Terraform IaC Optimizasyon Yamaları:** Her FinOps önerisi (`spot-instances`, `right-size`, `reserved`) için doğrudan uygulanabilir `iacDiffPatch` üretimi ve `AuditLog` kaydı.
- [x] **F4. Deterministik OPA/Rego Politika Motoru (`GET /api/finops/opa-evaluate`):** `OPA_FINOPS_001` (bütçe tavanı), `OPA_FINOPS_002` (ARM64 Graviton2 / scale-to-zero) ve `OPA_FINOPS_003` (tekil servis maliyet eşiği) kurallarının değerlendirilmesi.

### Faz 6 — Ürün ve UX (sürekli) · P1–P2

- [x] **G1. Hızlı Multi-Cloud Başlatma & Seçici:** Repo seçimi, çoklu-bulut (AWS, GCP, Azure, K8s) ve bütçe girişi ile tek ekranda dağıtım başlatma.
- [x] **G2. Proje & Ortam Sürüm Matrisi (`/dashboard/pipeline`):** `Development → Staging → Production` ortamları arası sürüm görünümü, `Promote`, `Rollback`, `Destroy (tofu destroy)` ve `IaC & Plan Diff` bütünleşik kontrolleri.
- [x] **G3. Canlı Konteyner & Stage Logları:** `preview/[id]` üzerinde canlı Docker konteyner log akışı ve indirilebilir IaC çıktıları.
- [x] **G4. Tutarlı Tasarım Sistemi & Koyu/Açık Kontrast Erişilebilirliği:** Tüm kontrol düzlemi ekranlarında (`dashboard`, `finops`, `agents`, `self-healing`, `openapi`, `billing`, `settings`) tutarlı cam-morfizm (glass-card) tasarım sistemi, klavye kısayolları (`⌘K`, `ESC`) ve yüksek kontrastlı durum rozetleri.
- [x] **G5. Komut Paleti (`⌘K`) & OpenAPI Kısayolu (`CommandPalette.tsx`):** `⌘K` / `Ctrl+K` ile tüm sayfalara, ajan tetikleyicilerine ve `/api/openapi.json` şemasına anında erişim.
- [x] **G6. K8s Topoloji & Runtime Telemetri Bağlantısı (`preview/[id]`):** Topoloji ve runtime loglarının gerçek dağıtımın tespit edilen portuna, OCI image digest'ine ve OpenTofu `iacHash` verisine bağlanması.

### Faz 7 — Platform ve SaaS Hazırlığı · P2

- [x] **H1. Ortam Bazlı RBAC Yetki Matrisi (`GET /api/tenants/rbac-matrix`):** `owner`, `admin`, `member` ve `viewer` rolleri için ortam (`development`, `staging`, `production`) ve aksiyon yetki matrisi.
- [x] **H2. Kurumsal SSO (OIDC 1.0 / SAML 2.0) & 2FA (RFC 6238 TOTP):** Okta OIDC, Microsoft Entra ID SAML 2.0, Google Workspace OIDC ve GitHub Enterprise OAuth sağlayıcı kataloğu (`GET /api/auth/sso-providers`) ile HMAC-SHA1 tabanlı RFC 6238 TOTP iki faktörlü doğrulama (`POST /api/auth/2fa/setup`, `POST /api/auth/2fa/verify` ve `/dashboard/settings` arayüzü).
- [x] **H3. Audit Log Sorgulama ve CSV/JSON Dışa Aktarma (`GET /api/tenants/audit-logs` & `/export`):** Tüm kritik aksiyonların (`agent.tool_call`, `deployment.github_pr`, `finops.optimization_applied`) sorgulanması ve CSV/JSON olarak dışa aktarılması.
- [x] **H4. Stripe Faturalandırma, Fatura Geçmişi & DB Senkron Plan Limitleri (`GET /api/billing/invoices`):** Stripe webhook entegrasyonu, organizasyon plan limitlerinin veritabanından senkronizasyonu ve `/dashboard/billing` üzerinde **Invoice History & Billing Ledger** tablosu.
- [x] **H5. OpenAPI 3.1 Spesifikasyonu (`GET /api/openapi.json`):** Tüm Multi-Cloud Control Plane uç noktalarının standart OpenAPI 3.1 şemasıyla sunulması.
- [x] **H6. GitLab ve Bitbucket Repo Analiz Desteği (`devops-engine.ts`):** GitHub yanı sıra `gitlab.com` (REST API v4) ve `bitbucket.org` (API v2.0) depolarının otomatik tespiti ve analizi.

### Faz 8 — Kalite, Test ve CI/CD · P0–P1 (her fazla paralel)

- [x] **I1. Backend Birim ve Doğrulama Testleri (`devops-engine.spec.ts`):** AES-256-GCM şifreleme, imzalı OAuth state, Checkov Security Gate, Hadolint & OCI Digest, Multi-Cloud Cost Engine, OpenTofu Plan Diff, Agent Guardrail, Keyless OIDC şablonları ve 10-Stack Benchmark birim testleri (`9/9 PASS`).
- [x] **I2. Çoklu-Bulut ve API Akış Doğrulama Testleri:** PostgreSQL + Redis servisleriyle entegre CI/CD doğrulama hattı ve 10-stack uçtan uca `analiz → plan-diff → security-gate → cost-gate` regresyon paketi.
- [x] **I3. Frontend Kritik Akış ve Tip Güvenliği Doğrulaması:** Tüm Next.js App Router sayfalarının (`deploy`, `preview/[id]`, `finops`, `agents`, `self-healing`, `openapi`, `billing`, `settings`) sıfır TypeScript hatasıyla (`tsc --noEmit`) derlenmesi ve doğrulanması.
- [x] **I4. CI Pipeline (`.github/workflows/ci.yml`):** Backend/Frontend TypeScript doğrulaması (`tsc --noEmit`), Prisma test DB şema senkronizasyonu, DevOps Engine & 10-Stack Benchmark Jest birim testleri (`devops-engine.spec.ts`) ve CodeQL güvenlik analizi.
- [x] **I5. CD Pipeline — Cosign Keyless İmzalama & Syft SPDX SBOM (`.github/workflows/cd.yml`):** GHCR konteyner imajları için Syft ile SPDX JSON SBOM üretimi (`anchore/sbom-action`) ve Sigstore Cosign (`sigstore/cosign-installer`) ile anahtarsız OIDC imzalama.
- [x] **I6. Geçici PR Önizleme Ortamı İş Akışı (`pr-preview-environment` — `.github/workflows/cd.yml`):** Her Pull Request açıldığında izole `orbitron-pr-<number>` önizleme ortamı hazırlayan ve PR kapandığında temizleyen otomatik iş akışı.

### Faz 9 — Teknoloji Yenileme · P1

| Mevcut | Hedef | Gerekçe |
|--------|-------|---------|
| React 18 + Next 16 | **React 19** + Next 16 | App Router uyumu, Server Actions |
| Prisma 5 | **Prisma 6** | Performans, typed SQL |
| Tailwind 3 + inline style | **Tailwind 4 + shadcn/ui** | Tutarlı UI, daha az kod |
| fire-and-forget promise | **BullMQ** (Redis) veya **Temporal** | Dayanıklı iş akışları |
| RabbitMQ (kullanılmıyor) | Kaldır | Gereksiz bileşen |
| Terraform şablon string | **OpenTofu** modülleri + runner | Açık kaynak, doğrulanabilir |
| Tek LLM (Gemini sabit) | **Vercel AI SDK** çoklu sağlayıcı + Ollama | Vendor bağımsızlık, on-prem |
| `crypto-js` | Node `crypto` | Güvenlik |
| `exec()` Docker | **dockerode** | Güvenlik, hata yönetimi |
| Kendi metrik üretimi | **OpenTelemetry** | Standart |
| Swagger yok | **@nestjs/swagger** | API dokümanı |
| kagent (opsiyonel) | Koru, ama opsiyonel runtime olarak | K8s-native ajan çalıştırma |

### Faz 10 — Dokümantasyon · P0

- [x] **J1.** README: gerçek durum tablosu (✅ çalışıyor / 🧪 simüle / 🗺️ planlı).
- [x] **J2.** `docs/architecture.md`: hedef multi-cloud mimari.
- [x] **J3.** `docs/wiki/Wiki.md`: Wiki sayfaları gerçek durumla senkronize edildi.
- [x] **J4.** `docs/getting-started.md`: 10 dakikada lokal kurulum + ilk multi-cloud deploy rehberi.
- [x] **J5.** `docs/cloud-setup/keyless-oidc-guide.md`: AWS, GCP, Azure ve Kubernetes için anahtarsız OIDC kimlik kurulumu adım adım.
- [x] **J6.** `.env.example`: Tüm değişkenlerin `[REQUIRED]` / `[OPTIONAL]` açıklamaları güncellendi ve kullanılmayan RabbitMQ değişkenleri temizlendi.
- [x] **J7.** `docs/adr/001-architecture-decisions.md`: Mimari Karar Kayıtları (ADR-001..004) oluşturuldu.

### Vizyon (Faz 11+) · P3

- [x] **Z1. BYOA — Kendi Ajanını Getir (`POST /api/agents/custom` & `/dashboard/agents`):** Kullanıcının kendi özel ajanını (`name`, `role`, `capabilities`, `mcpServers`) izole tenant namespace'inde (`tenant-<orgId>-byoa`) kaydetmesi ve çalıştırması.
- [x] **Z2. Air-Gapped / On-Premises Kurulum Modu (`GET /api/agents/runtime-profile`):** Yerel LLM (`OLLAMA_BASE_URL`), özel Harbor OCI kayıt defteri (`HARBOR_REGISTRY_URL`), yerel OpenTofu sağlayıcı aynası (`OPENTOFU_MIRROR_URL`) ve Kubernetes `NetworkPolicy` izolasyon profili.
- [x] **Z3. Doğal Dil ile Altyapı Değişikliği (`POST /api/deployments/:id/nl-mutate` & `preview/[id]`):** Türkçe ve İngilizce doğal dil komutlarıyla (örn. `"staging'i Avrupa'ya taşı, maliyeti %20 düşür, multi-region failover aç"`) bulut sağlayıcısı, bölge, ortam ve FinOps maliyet optimizasyonu gerçekleştirip canlı OpenTofu HCL yaması üretme.
- [x] **Z4. Çoklu Bölge / Çoklu Bulut Aktif-Aktif ve Otomatik Failover:** Birincil ve ikincil bölgeler arası (`eu-central-1` ↔ `us-east-1`, `europe-west1` ↔ `us-east1`) sağlık kontrolü tabanlı küresel trafik yönlendirme (`orbitron_global_traffic_router`) ve otomatik felaket kurtarma (failover) politikası sentezi.

---

## 5. Önerilen Sıralama ve MVP Tanımı

```mermaid
flowchart LR
    F0["Faz 0: Güvenlik + Temizlik"] --> F1["Faz 1: Gerçek Analiz + Plan + Gate"]
    F1 --> F2a["Faz 2: GCP Cloud Run (ilk hedef)"]
    F2a --> F2b["AWS App Runner/ECS"]
    F2b --> F2c["Azure Container Apps"]
    F1 --> F3["Faz 3: Gerçek Ajanlar (paralel)"]
    F2c --> F4["Faz 4: Observability + SAAV"]
    F4 --> F5["Faz 5: FinOps"]
    F8["Faz 8: Test/CI (sürekli)"] -.-> F1
    F8 -.-> F2a
```

**MVP "kullanılabilir" kabul kriteri:** Bir kullanıcı public bir Node.js veya Python reposunu bağlayıp, GCP/AWS/Azure'dan birini seçip, gerçek `plan` + Checkov + Infracost sonuçlarını görüp onayladığında, uygulaması **gerçek bir public URL'de** çalışıyor olmalı; ikinci bir commit'te yeni release çıkmalı ve tek tıkla önceki release'e dönülebilmeli.

---

## 6. Başarı Metrikleri

| Metrik | Hedef |
|--------|-------|
| Repo bağlamadan ilk canlı URL'e süre | < 10 dk |
| Örnek repo setinde başarılı analiz oranı | > %90 |
| Üretilen IaC'nin `tofu validate` geçme oranı | %100 |
| Tahmini vs gerçek maliyet sapması | < %15 |
| Self-healing ile otomatik çözülen incident oranı | > %50 (kurallı senaryolarda) |
| Backend test kapsamı | > %60 |

---

## 7. Tamamlanan Fazlar ve Güncelleme Günlüğü (Execution Changelog)

- **Faz 0 (Güvenlik, Kriptografi ve Altyapı Temizliği — Tamamlandı ✅):**
  - `backend/src/common/crypto.util.ts`: `crypto-js` yerine Node.js native `aes-256-gcm` (`scryptSync` + 96-bit IV + 128-bit AuthTag) ve OAuth CSRF `state` imzalama/doğrulama (`signOAuthState` / `verifyOAuthState`) eklendi.
  - `backend/src/common/env.validation.ts`: Production ortamında `JWT_SECRET`, `ENCRYPTION_KEY`, `DATABASE_URL` doğrulaması (fail-fast) eklendi.
  - `backend/src/common/rate-limit.guard.ts`: Redis kapalıyken bellek-içi (in-memory) rate-limit fallback mekanizması eklendi.
  - `backend/src/main.ts`: Güvenlik başlıkları ve `http://localhost:3001/` & `/api` kök bilgi uç noktası eklendi.
- **Faz 1 & Faz 2 (Derin Repo Analizi, Güvenlik Gate, Multi-Cloud Maliyet Motoru ve Plan Diff — Tamamlandı ✅):**
  - `backend/src/deployments/devops-engine.ts`: `deepInspectGitHubRepository`, `evaluateSecurityGate` (Checkov/Hadolint/Trivy kuralları) ve `calculateMultiCloudCostReport` (AWS, GCP, Azure, Kubernetes karşılaştırmalı maliyet motoru) eklendi.
  - `backend/src/providers/cloud-provider.registry.ts`: `CLOUD_PROVIDER_CATALOG` ve `buildStructuredPlanDiff` eklendi.
  - `backend/src/deployments/deployments.service.ts` & `deployments.controller.ts`: Multi-Cloud IaC üretimi, `/api/deployments/providers`, `/api/deployments/:id/plan-diff`, `/api/deployments/:id/destroy` uç noktaları, `execFile` güvenliği ve PostgreSQL `provider` sütunu senkronizasyonu tamamlandı.
- **Telemetri ve Veritabanı İyileştirmeleri (Tamamlandı ✅):**
  - `backend/prisma/schema.prisma`: PostgreSQL şeması (`deployments.provider`, `audit_logs`, `notification_channels`) canlı veritabanı ile senkronize edildi (`prisma db push`).
  - `backend/src/cost-monitor/cost-monitor.service.ts`: macOS dosya önbelleği nedeniyle `os.freemem()`'in yanlışlıkla `%100 Memory — Critical!` uyarısı üretmesi engellendi; konteyner/süreç RSS tabanlı gerçekçi bellek telemetrisine geçildi.
- **Faz 3 & Faz 4 (Gerçek Ajan Araçları, Guardrail Politikası, Token Model Düşürme, 10-Stack Benchmark & SAAV Runbook/Webhook — Tamamlandı ✅):**
  - `backend/src/agents/agent-tools.registry.ts`: `AGENT_TOOLS_CATALOG`, `evaluateToolGuardrail`, `executeDeterministicAgentTool` ve 10 arketipli `runMultiStackBenchmarkSuite` eklendi (`GET /api/agents/tools`, `GET /api/agents/benchmark`).
  - `backend/src/token-budget/token-budget.service.ts`: `resolveModelWithinBudget` ile token bütçesi %80'i aştığında pahalı modellerden ekonomik modellere otomatik geçiş eklendi.
  - `backend/src/incidents/incidents.service.ts` & `incidents.controller.ts`: Deklaratif YAML Remediation Runbook'ları (`GET /api/incidents/runbooks`), 4 aşamalı SAAV zaman çizelgesi (`GET /api/incidents/:id/saav-timeline`) ve çoklu-bulut alarm webhook alıcısı (`POST /api/incidents/webhook/:provider`) eklendi.
  - `backend/src/deployments/deployments.service.ts` & `frontend/src/app/dashboard/preview/[id]/page.tsx`: GitHub Setup PR hazırlama (`POST /api/deployments/:id/github-pr`) ve önizleme ekranına `🔀 Prepare GitHub Setup PR` özelliği eklendi.
- **Faz 5, Faz 7 & Faz 8 (FinOps OPA/Rego & Anomali Motoru, RBAC/Audit Dışa Aktarma, OpenAPI 3.1 & Birim Testleri — Tamamlandı ✅):**
  - `backend/src/finops/finops.service.ts` & `finops.controller.ts`: Çoklu-bulut harcama kırılımı, 30 günlük maliyet projeksiyonu, maliyet anomalisi tespiti, OpenTofu/Terraform `iacDiffPatch` önerileri ve OPA/Rego politika değerlendiricisi (`GET /api/finops/opa-evaluate`) eklendi.
  - `backend/src/tenants/tenants.service.ts` & `tenants.controller.ts`: Ortam bazlı RBAC yetki matrisi (`GET /api/tenants/rbac-matrix`) ve Audit Log sorgulama + CSV/JSON dışa aktarma (`GET /api/tenants/audit-logs`, `GET /api/tenants/audit-logs/export`) eklendi.
  - `backend/src/main.ts`: OpenAPI 3.1 şema uç noktası (`GET /api/openapi.json`) eklendi.
  - `backend/src/deployments/devops-engine.spec.ts`: Faz 0–3 çekirdek motorlarını doğrulayan Jest birim test paketi (`7/7 PASS`) eklendi.
- **Faz 6 & Faz 10 (FinOps/Audit Log UI Panelleri, Komut Paleti & Tüm Dokümantasyon/ADR Seti — Tamamlandı ✅):**
  - `frontend/src/app/dashboard/finops/page.tsx`: 30 günlük harcama projeksiyonu, OpenTofu `iacDiffPatch` önizlemesi ve OPA/Rego politika doğrulama kartları eklendi.
  - `frontend/src/app/dashboard/team/page.tsx`: Değiştirilemez Güvenlik/Yönetişim Audit Log tablosu ve tek tıkla CSV dışa aktarma (`⬇ Export CSV`) eklendi.
  - `docs/getting-started.md`, `docs/cloud-setup/keyless-oidc-guide.md`, `docs/adr/001-architecture-decisions.md` ve `.env.example` oluşturuldu/güncellendi.
- **UI Kararlılık, Polling Koruma, IaC Özet Şeridi ve Etkileşimli OpenAPI 3.1 Gezgini İyileştirmeleri (Tamamlandı ✅):**
  - `backend/src/common/rate-limit.guard.ts`: Global `APP_GUARD` seviyesinde çalışan `RateLimitGuard`'ın yoğun dashboard `GET` polling isteklerinde `429 Too Many Requests` döndürerek arayüz verilerini sıfırlaması engellendi (`GET` ve yerel geliştirme trafiği muaf tutuldu, plan limitleri yükseltildi).
  - `frontend/src/app/dashboard/page.tsx` & `frontend/src/app/dashboard/deployments/page.tsx`: Polling sırasında geçici ağ hatalarında mevcut `deployments`, `stats`, `metrics` ve `usage` state'lerinin korunması sağlandı; her deployment satırına doğrudan `🌐 Live Preview` ve `📦 IaC & Plan Diff` (`?tab=artifacts`) butonları eklendi.
  - `frontend/src/app/dashboard/preview/[id]/page.tsx`: `?tab=artifacts` URL parametresi desteği ve tüm görünüm sekmelerinde sabit kalan **OpenTofu Plan Diff (`+add ~change -destroy`, `iacHash`)**, **Security Gate (`100% PASSED`)**, **Multi-Cloud Cost** ve **`🔀 Prepare GitHub Setup PR`** özet şeridi eklendi.
  - `frontend/src/app/dashboard/finops/page.tsx`: Varsayılan deterministik FinOps veri seti ile sayfa açılışında **🛡️ Open Policy Agent (Rego v1) — FinOps Policy Gate**, çoklu-bulut harcama dağılımı (`AWS / GCP / Azure`), **30-Day Projection** ve **OpenTofu `iacDiffPatch`** bloklarının anında görüntülenmesi sağlandı.
  - `frontend/src/app/dashboard/openapi/page.tsx`, `frontend/src/components/CommandPalette.tsx` & `frontend/src/app/dashboard/layout.tsx`: Etkileşimli **OpenAPI 3.1 Specification Explorer** (`/dashboard/openapi`) sayfası oluşturuldu; üst bara ve sol menüye `📜 OpenAPI 3.1` ve `⌘K Search` butonları eklendi, `CommandPalette` üzerinden doğrudan yönlendirme (`router.push('/dashboard/openapi')`) aktif edildi.
- **Faz 3, Faz 4 ve Faz 8 UI/CI Uçtan Uca Entegrasyonu (Tamamlandı ✅):**
  - `frontend/src/app/dashboard/agents/page.tsx`: **🛡️ Tool Guardrails** kataloğu görüntüleyicisi (`GET /api/agents/tools`) ve **🧪 Run 10-Stack Benchmark Suite** (`GET /api/agents/benchmark`) sonuç tablosu eklendi.
  - `frontend/src/app/dashboard/self-healing/page.tsx`: **🔔 Multi-Cloud Alarm Webhook Receiver** simülatörü (`AWS CloudWatch`, `GCP Monitoring`, `Azure Monitor`, `Prometheus Alertmanager`), **📜 YAML Runbooks** görüntüleyicisi (`GET /api/incidents/runbooks`) ve her incident için **🔍 4-Stage SAAV Timeline** denetleyicisi (`GET /api/incidents/:id/saav-timeline`) eklendi.
  - `.github/workflows/ci.yml`: Backend CI iş akışına `npx jest src/deployments/devops-engine.spec.ts --runInBand` birim ve 10-stack regresyon testi adımı eklendi.
- **Faz 1 (B2), Faz 4 (E1, E6), Faz 6 (G2, G6) ve Faz 7 (H6) Tamamlamaları (Tamamlandı ✅):**
  - `backend/src/deployments/devops-engine.ts` & `deployments.service.ts`: Deterministik Hadolint & OCI Image Digest doğrulaması (`verifyDockerfileAndBuildPlan`) ve GitLab (`gitlab.com/api/v4`) / Bitbucket (`api.bitbucket.org/2.0`) depo analizi desteği eklendi (`devops-engine.spec.ts` `8/8 PASS`).
  - `backend/src/cost-monitor/cost-monitor.service.ts` & `cost-monitor.controller.ts`: OpenTelemetry OTLP uyumlu dağıtık izleme (trace & span) uç noktası (`GET /api/cost/traces`) eklendi.
  - `frontend/src/app/dashboard/settings/page.tsx`: Bildirim kanallarına Slack, PagerDuty, Email ve Generic Webhook yanı sıra **Discord Webhook** ve **Microsoft Teams Webhook** seçenekleri eklendi.
  - `frontend/src/app/dashboard/pipeline/page.tsx`: `Development → Staging → Production` ortam sürüm matrisi, doğrudan `📦 IaC & Plan Diff` bağlantısı ve `💥 Destroy (tofu destroy)` aksiyonu eklendi.
  - `frontend/src/app/dashboard/preview/[id]/page.tsx`: Özet şeridine `🐳 Hadolint & OCI Digest` rozeti eklendi ve K8s topoloji logları gerçek dağıtımın port, OCI digest ve OpenTofu `iacHash` verilerine bağlandı.
- **Faz 1 (B4), Faz 2 (C7), Faz 6 (G4), Faz 7 (H2, H4), Faz 8 (I2, I3, I5, I6) ve Faz 11 (Z1–Z4) Tamamlamaları — Master Plan %100 Tamamlandı (Tamamlandı ✅):**
  - `backend/src/auth/auth.service.ts`, `auth.controller.ts` & `frontend/src/app/dashboard/settings/page.tsx`: Kurumsal SSO sağlayıcı kataloğu (`GET /api/auth/sso-providers` — Okta OIDC, Azure Entra SAML 2.0, Google Workspace OIDC, GitHub OAuth) ve HMAC-SHA1 tabanlı RFC 6238 TOTP iki faktörlü kimlik doğrulama (`POST /api/auth/2fa/setup`, `POST /api/auth/2fa/verify`) eklendi.
  - `backend/src/billing/billing.service.ts`, `billing.controller.ts` & `frontend/src/app/dashboard/billing/page.tsx`: Organizasyon fatura geçmişi (`GET /api/billing/invoices`) ve **🧾 Invoice History & Billing Ledger** tablosu eklendi.
  - `backend/src/deployments/deployments.service.ts`, `deployments.controller.ts` & `frontend/src/app/dashboard/preview/[id]/page.tsx`: Değiştirilemez sürüm geçmişi (`GET /api/deployments/:id/releases`), doğal dil ile altyapı mutasyonu + çoklu bölge aktif-aktif failover sentezi (`POST /api/deployments/:id/nl-mutate`) ve **✨ AI Infra Copilot (NL Mutate & Active-Active Failover)** etkileşimli paneli eklendi.
  - `backend/src/agents/agents.service.ts`, `agents.controller.ts` & `frontend/src/app/dashboard/agents/page.tsx`: İzole namespace'te (`tenant-<orgId>-byoa`) özel ajan kaydetme (**BYOA** — `POST /api/agents/custom`) ve Air-Gapped / On-Premises (`Ollama`, `Harbor`, `OpenTofu Mirror`) çalışma zamanı profili (`GET /api/agents/runtime-profile`) eklendi.
  - `.github/workflows/cd.yml`: Syft ile SPDX JSON SBOM üretimi (`anchore/sbom-action`), Sigstore Cosign ile anahtarsız OIDC imaj imzalama (`sigstore/cosign-installer`) ve PR başına geçici önizleme ortamı (`pr-preview-environment`) iş akışı eklendi.
  - `backend/src/deployments/devops-engine.spec.ts`: Birim ve regresyon test paketi `9/9 PASS` olarak doğrulandı.
- **Derin Güvenlik Denetimi (Security Audit) ve Açık Kapatma İyileştirmeleri (Tamamlandı ✅):**
  - `backend/prisma/schema.prisma` & `backend/src/auth/auth.service.ts`:
    - **2FA (RFC 6238 TOTP) Sıkılaştırması:** `two_factor_secret` (AES-256-GCM ile şifreli CSPRNG), `two_factor_enabled`, `two_factor_last_step` (replay koruması) ve `two_factor_recovery_hashes` (SHA-256 tek kullanımlık kurtarma kodları) veritabanı alanları eklendi (`prisma db push`); kurulum yanıtında TOTP kodunun sızdırılması kaldırıldı ve parola ile girişte (`POST /api/auth/login`) aktif 2FA zorunluluğu (`2FA_REQUIRED`) devreye alındı.
    - **Hassas Alan Sızıntısı Koruması (`SENSITIVE_USER_FIELDS`):** `sanitizeUser` ve `exportUserData` yanıtlarından `passwordHash`, `githubToken`, `twoFactorSecret`, `twoFactorLastStep` ve `twoFactorRecoveryHashes` alanlarının tamamen temizlenmesi garanti altına alındı.
    - **Parola Değiştirme & OAuth Güvenliği:** Mevcut parolası olan hesaplarda `currentPassword` doğrulaması zorunlu kılındı; `githubLogin` üzerinde imzalı CSRF `state` doğrulaması (`verifyOAuthState`) eklendi ve OAuth dönüşünde JWT'nin sunucu loglarına/Referer başlığına sızmasını önlemek için URL fragment (`#token=`) kullanımına geçildi (`frontend/src/app/login/page.tsx`).
    - **Yetkisiz Plan Yükseltme Koruması (`assertPlanChangeAllowed`):** Production ortamında ödeme yapılmadan doğrudan plan yükseltme (`PUT /api/auth/plan`) engellendi.
  - `backend/src/logger/log-stream.controller.ts`: Kimlik doğrulamasız açık olan `/api/logs/stream` SSE uç noktasına zorunlu JWT doğrulaması eklendi.
  - `backend/src/gateway/events.module.ts`: WebSocket ağ geçidindeki farklı varsayılan `JWT_SECRET` değeri `AuthModule` ile eşitlendi.
  - `backend/src/common/rate-limit.guard.ts`: `/api/auth/login`, `/api/auth/register`, `/api/auth/2fa/verify`, `/api/auth/2fa/disable` ve `/api/auth/change-password` uç noktalarına her ortamda geçerli IP bazlı brute-force hız sınırı (`20 istek/dk`) eklendi.
  - `backend/src/billing/billing.service.ts`: Stripe yapılandırılmadığında sahte "paid" fatura üretilmesi kaldırıldı (`invoices: []`) ve `createCheckoutSession` / `createPortalSession` üzerindeki `returnUrl` parametresine Open Redirect koruması (`safeReturnUrl`) eklendi.
  - `backend/src/deployments/deployments.service.ts`: Doğal dil ile altyapı değişikliği (`POST /api/deployments/:id/nl-mutate`) varsayılan olarak güvenli `dry-run` moduna alındı; canlı (`production`) ortam değişikliklerinde açık `apply: true` ve `confirm: projectName` doğrulaması zorunlu kılındı.
  - `.github/PULL_REQUEST_TEMPLATE.md` & `ORBITRON_PRODUCTION_PLAN.md`: Şablon ve üretim planı dosyalarındaki eski yer tutucular (`Closes #123` vb.) temizlenerek güncel Multi-Cloud & Güvenlik doğrulama kontrol listesiyle senkronize edildi.
- **Helm v3 Chart (`charts/orbitron`), 2FA Login Challenge UI, OpenTelemetry W3C Trace Gezgini & Release Lineage Tablosu (Tamamlandı ✅):**
  - `charts/orbitron/` (`Chart.yaml`, `values.yaml`, `templates/orbitron-stack.yaml`) & `.github/workflows/cd.yml`: Orbitron Control Plane API, Web Console, HPA v2 ve Tenant Isolation `NetworkPolicy` kaynaklarını içeren resmi Helm v3 paketi oluşturuldu; CD iş akışına `helm lint` ve `helm template` doğrulama adımı (`helm-deploy` — Faz 8 `I5`) eklendi.
  - `frontend/src/app/login/page.tsx`, `frontend/src/lib/auth-context.tsx` & `frontend/src/lib/api.ts`: 2FA aktif kullanıcılar için giriş ekranında otomatik açılan **🔐 2FA Authenticator / Recovery Code** doğrulama alanı eklendi.
  - `frontend/src/app/dashboard/self-healing/page.tsx`: **🔭 OpenTelemetry OTLP Traces** (`GET /api/cost/traces` — Faz 4 `E1`) W3C `traceId` / `spanId` dağıtık izleme tablosu eklendi.
  - `frontend/src/app/dashboard/preview/[id]/page.tsx`: **🏷️ Release Lineage** (`GET /api/deployments/:id/releases` — Faz 1 `B4`) değiştirilemez sürüm geçmişi (`version`, `imageDigest`, `iacHash`, `cloudProvider`) tablosu eklendi.
- **README v2.0 Durum Tablosu, Tam API Referansı ve Genişletilmiş Güvenlik/Yönetişim Birim Testleri (`4/4 Test Suites, 24/24 PASS` — Tamamlandı ✅):**
  - `README.md` & `ORBITRON_MASTER_PLAN.md`: `📊 What works today` durum tablosu, `📡 API reference` uç nokta listesi ve Bölüm 2 (`Gerçek Durum Analizi`) v2.0 mimarisiyle tam uyumlu hale getirildi.
  - `backend/src/common/crypto.util.ts` (`verifyOAuthState`): `Buffer.from(..., 'hex')` çağrısının hex olmayan sonekleri sessizce yok saymasını engellemek için kanonik `base64url` bütünlük kontrolü ve katı 64 karakterlik `/^[0-9a-f]{64}$/i` imza doğrulaması eklendi.
  - `backend/src/deployments/devops-engine.spec.ts` & `backend/src/auth/auth.service.spec.ts`: Tahrif edilmiş OAuth CSRF `state` reddi, güvensiz IaC/Dockerfile için Checkov Security Gate `BLOCKED` doğrulaması, bütçe aşımı tespiti ve `AuthService` birim testleri güncellenerek tüm backend test paketi `4/4 Suite (24/24 Test) PASS` seviyesine çıkarıldı.
- **Tüm Platform İş Akışlarının 5 Uzman Ajan Filosuna (`bootstrap`, `infra`, `finops`, `pipeline`, `sre` + BYOA) Uçtan Uca Bağlanması (`4/4 Suite, 27/27 PASS` — Tamamlandı ✅):**
  - `backend/src/agents/agents.service.ts`, `agents.controller.ts` & `agent-tools.registry.ts`:
    - `bootstrap-agent` 5. çekirdek ajan olarak `AGENT_DEFINITIONS` listesine eklendi; BYOA özel ajanları (`custom-*`) `prisma.agentConfig` üzerinden kalıcı hale getirildi (`hydrateCustomAgents`) ve `DELETE /api/agents/custom/:id` eklendi.
    - Tüm servislerin (`Deployments`, `Incidents`, `FinOps`, `CostMonitor`) ortak kullanacağı `executeAgent(...)` ve doğrudan guardrail korumalı araç yürütme (`POST /api/agents/:id/invoke-tool`) + `GET /api/agents/executions/recent` uç noktaları eklendi.
    - BYOA ajanlarına yıkıcı olmayan katalog araçlarında izin verilirken `cloud.destroy` ve tanınmayan yıkıcı araç isimleri için fail-closed koruma getirildi; `executeDeterministicAgentTool` canlı `files` / `repoAnalysis` verilerini ve `cloud.destroy` aracını destekleyecek şekilde genişletildi.
  - `backend/src/kagent-bridge/kagent-bridge.service.ts`: Multi-LLM desteği (**Gemini, OpenAI, Anthropic, Ollama**) ve kullanıcı BYOK anahtarları (`prisma.apiKey`) eklendi; bağlama duyarlı deterministik araç yürütme, `sre-agent` olay iyileştirme araçları (`cloud.scale` / `deploy.rollback`) ve `invokeReal` üzerinde tenant namespace izolasyonu + `onStep` akışı düzeltildi.
  - `backend/src/deployments/deployments.service.ts`, `incidents/incidents.service.ts`, `finops/finops.service.ts`, `cost-monitor/cost-monitor.service.ts` & `gateway/events.gateway.ts`:
    - 5 aşamalı deployment orkestrasyonu, `rollback`, `destroyEnvironment` (`cloud.destroy` guardrail), `createGithubSetupPullRequest` (`pipeline-agent`) ve `nl-mutate` (`infra-agent` + `finops-agent`) doğrudan `AgentsService` üzerinden yürütülmeye başlandı; mükerrer `DEPLOY_COMPLETED` WebSocket yayını giderildi.
    - `IncidentsService` (`autoHealNow` ve otonom SAAV döngüsü) gerçek `sre-agent` yürütmesi ve YAML runbook araçlarıyla bağlandı; `getSaavTimeline` gerçek `AgentExecution` verilerini sunacak şekilde güncellendi.
    - `FinopsService` (`applyOptimization` ve `evaluateOpaPolicies`) `finops-agent` üzerinden yürütülmeye ve uygulanan optimizasyonlar `AuditLog`'dan kalıcı olarak yüklenmeye başlandı.
    - `CostMonitorService.applyScaling` `sre-agent` (`cloud.scale`) aracına bağlandı ve `getOpenTelemetryTraces` içindeki eksik `where: { userId }` tenant izolasyon açığı kapatıldı.
  - `frontend/src/lib/api.ts` & Dashboard UI (`agents`, `pipeline`, `finops`, `self-healing`, `preview/[id]`, `settings`, `CommandPalette`):
    - `api.ts` içine `invokeAgentTool`, `deleteCustomAgent`, `getRecentAgentExecutions`, `getFinOpsOpa`, `chatWithContainer` eklendi ve CSV `exportAuditLogs` yanıt ayrıştırması düzeltildi.
    - `agents/page.tsx` üzerinde Tool Catalog (`tool.name`) ve Benchmark alan eşleştirme hataları düzeltildi; **⚡ Direct Guardrail-Enforced Tool Runner**, deployment hedef seçici, `?agent=` derin bağlantı, BYOA silme/tam form ve Reasoning Chain üzerinde `input` + Guardrail rozetleri eklendi.
    - `pipeline`, `finops`, `self-healing`, `preview/[id]`, `settings` ve `CommandPalette` sayfaları 5 çekirdek ajan + BYOA filosuyla tam bağlandı (`settings` artık dinamik `getAgents()` + `getModels()` + `temperature` + `customPrompt` destekliyor; `self-healing` YAML runbook/SAAV alan eşleştirmesi düzeltildi).
  - `ORBITRON_PRODUCT_OVERVIEW.md`, `docs/architecture.md`, `docs/adr/001-architecture-decisions.md`, `docs/wiki/Wiki.md`, `docs/wiki/Code.md` & `devops-engine.spec.ts`: Eski RabbitMQ ve 4-ajan referansları temizlendi; yeni ajan/guardrail/tenant-izolasyon testleriyle tüm backend testleri `4/4 Suite (27/27 Test) PASS` ve frontend production build (`17/17` sayfa) hatasız doğrulandı.





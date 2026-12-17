# Keyless cloud access for the generated workflow

The `.github/workflows/deploy.yml` that Orbitron generates never uses stored cloud keys. GitHub Actions gets a short-lived OIDC token for each run, and your cloud account trusts that token only for your repository and the GitHub environment the job runs in. This page sets up that trust once per cloud.

The deploy job runs in a GitHub environment named after the deployment's environment (`production`, `staging` or `development`), so the token's subject is:

```
repo:<owner>/<repo>:environment:<environment>
```

Create that environment under the repository's **Settings, Environments**. For `production`, add required reviewers there: GitHub then holds each deploy until someone approves it, just as Orbitron does.

The values below go under **Settings, Secrets and variables, Actions, Variables** (not secrets: none of them is secret).

## AWS

| Variable | Value |
|----------|-------|
| `AWS_DEPLOY_ROLE_ARN` | The role created below |
| `TF_STATE_BUCKET` | An S3 bucket for state. Locking uses an S3 lock file (`use_lockfile`), no DynamoDB table |

```bash
# Once per account: trust GitHub's token issuer
aws iam create-open-id-connect-provider \
  --url https://token.actions.githubusercontent.com \
  --client-id-list sts.amazonaws.com

# A role only this repository's production environment can assume
cat > trust.json <<'EOF'
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Federated": "arn:aws:iam::<account-id>:oidc-provider/token.actions.githubusercontent.com" },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
        "token.actions.githubusercontent.com:sub": "repo:<owner>/<repo>:environment:production"
      }
    }
  }]
}
EOF
aws iam create-role --role-name orbitron-deploy-production --assume-role-policy-document file://trust.json

# State bucket, versioned and private
aws s3api create-bucket --bucket <state-bucket> --region us-east-1
aws s3api put-bucket-versioning --bucket <state-bucket> --versioning-configuration Status=Enabled
aws s3api put-public-access-block --bucket <state-bucket> \
  --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
```

Attach a policy that covers what the bundle creates (VPC, ECS, ECR, the load balancer, RDS, KMS, CloudWatch logs, IAM roles for the tasks) and the state bucket. Start broad in a sandbox account, then narrow it with IAM Access Analyzer's policy generation from the CloudTrail of a real run.

## Google Cloud

| Variable | Value |
|----------|-------|
| `GCP_PROJECT_ID` | The project |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | `projects/<number>/locations/global/workloadIdentityPools/github/providers/github` |
| `GCP_DEPLOY_SERVICE_ACCOUNT` | `orbitron-deploy@<project>.iam.gserviceaccount.com` |
| `TF_STATE_BUCKET` | A Cloud Storage bucket for state |

```bash
gcloud iam workload-identity-pools create github --location=global --display-name="GitHub Actions"

# Google requires a condition on GitHub providers; this one admits only your repository
gcloud iam workload-identity-pools providers create-oidc github \
  --location=global --workload-identity-pool=github \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.environment=assertion.environment" \
  --attribute-condition="assertion.repository == '<owner>/<repo>'"

gcloud iam service-accounts create orbitron-deploy

# Only the production environment of that repository may act as the service account
gcloud iam service-accounts add-iam-policy-binding orbitron-deploy@<project>.iam.gserviceaccount.com \
  --role=roles/iam.workloadIdentityUser \
  --member="principal://iam.googleapis.com/projects/<number>/locations/global/workloadIdentityPools/github/subject/repo:<owner>/<repo>:environment:production"

gcloud storage buckets create gs://<state-bucket> --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets update gs://<state-bucket> --versioning
```

Grant the service account roles for Cloud Run, Artifact Registry, Cloud SQL, service accounts and the state bucket, for example `roles/run.admin`, `roles/artifactregistry.admin`, `roles/cloudsql.admin`, `roles/iam.serviceAccountUser` and `roles/storage.objectAdmin` on the bucket. Narrow them once the first deploy works.

## Azure

| Variable | Value |
|----------|-------|
| `AZURE_CLIENT_ID` | The app registration's client id |
| `AZURE_TENANT_ID` | Your tenant |
| `AZURE_SUBSCRIPTION_ID` | The subscription to deploy into |
| `TF_STATE_RESOURCE_GROUP`, `TF_STATE_STORAGE_ACCOUNT` | Where state lives, in a container named `tfstate` |

```bash
az ad app create --display-name orbitron-deploy
az ad sp create --id <client-id>

az ad app federated-credential create --id <client-id> --parameters '{
  "name": "github-production",
  "issuer": "https://token.actions.githubusercontent.com",
  "subject": "repo:<owner>/<repo>:environment:production",
  "audiences": ["api://AzureADTokenExchange"]
}'

az role assignment create --assignee <client-id> --role Contributor --scope /subscriptions/<subscription-id>
# the bundle assigns AcrPull to the app's identity, which needs this as well
az role assignment create --assignee <client-id> --role "Role Based Access Control Administrator" \
  --scope /subscriptions/<subscription-id>

# State, read and written with Entra ID rather than an account key
az group create --name <state-rg> --location eastus
az storage account create --name <stateaccount> --resource-group <state-rg> --sku Standard_LRS \
  --allow-blob-public-access false --min-tls-version TLS1_2
az storage container create --name tfstate --account-name <stateaccount> --auth-mode login
az role assignment create --assignee <client-id> --role "Storage Blob Data Contributor" \
  --scope $(az storage account show --name <stateaccount> --query id -o tsv)
```

The workflow sets `ARM_USE_OIDC`, so OpenTofu signs in with the same federated token as `azure/login`.

## Kubernetes

Kubernetes has no single OIDC trust that works everywhere, so the workflow reads a kubeconfig from the `KUBECONFIG` secret. Give it a ServiceAccount that can only manage the app's namespace, with a token that expires:

```bash
kubectl create namespace <app>
kubectl -n <app> create serviceaccount deployer
kubectl -n <app> create rolebinding deployer --clusterrole=edit --serviceaccount=<app>:deployer
kubectl -n <app> create token deployer --duration=720h    # put this token in the kubeconfig you store
```

On EKS, GKE and AKS you can instead combine the cloud setup above with the cluster's own access entries, and drop the stored kubeconfig.

## Checking it

Push to the default branch. In the run, the sign-in step should print the assumed identity, and `tofu plan` should run without any key in the repository. If the token is refused, compare the subject in the error with the one you trusted: a missing `environment:` part means the job did not run in a GitHub environment.

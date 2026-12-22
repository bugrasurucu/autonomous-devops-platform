# Applying to your AWS account

Orbitron can create the generated AWS infrastructure in your own account. It is off until the server and its runner are set up for it, and an account is connected.

1. A run checks the generated files, then plans them against your account with **read-only** access.
2. It stops and shows what the plan creates and changes. This happens in every environment, not only in production.
3. When you approve, Orbitron applies **that saved plan**. If the state or the plan file changed in between, nothing is applied and you run the pipeline again.

Orbitron stores no AWS key. For each job it signs a token that lasts five minutes, and AWS trades it for a session of your role that ends by itself.

## What it does not do

- It never deletes or replaces anything in your account. A plan that would do so fails the run and names the resources; apply that change with the generated workflow. There are two exceptions, both listed for you before you approve: a new revision of the ECS task definition, and a resource whose creation never finished because an earlier apply failed or was stopped.
- It does not remove the infrastructure when you delete the deployment. Run `tofu destroy` in the generated `infra` folder.
- It does not push your image. Merge the generated files, and the workflow builds the image, pushes it to ECR and updates the service. Until then the ECS service has nothing to run. Orbitron and the workflow use the same state, so either can go first.
- Google Cloud and Azure still go through the generated workflow only.

> The feature is tested against a local AWS API, with a token service that checks signatures and trust as AWS does. It has not been run against AWS itself yet. Try it in a sandbox account first. What it creates costs money.

## Set up the server

AWS reads the server's public key, so the API needs a public `https` address.

```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out oidc.pem

# .env
OIDC_ISSUER_URL=https://orbitron.example.com/api
OIDC_PRIVATE_KEY=<base64 of oidc.pem, on one line>
RUNNER_PROVISION=aws        # localstack,aws for both
```

`https://orbitron.example.com/api/.well-known/openid-configuration` must answer from the internet. Whoever holds the key can enter every connected account, so keep it like a root password. To replace it, change it and restart the API: tokens signed with the old key stop working within five minutes.

## Connect an account

**Settings, AWS accounts** shows the exact trust policy for each environment. In AWS:

```bash
aws iam create-open-id-connect-provider \
  --url https://orbitron.example.com/api \
  --client-id-list sts.amazonaws.com

aws iam create-role --role-name orbitron-staging --assume-role-policy-document file://trust.json
```

The role needs the permissions and the state bucket described for the generated workflow in [Keyless cloud access](keyless-cloud-access.md#aws). Use the same bucket as the workflow, encrypted with S3's own keys (the default): the read-only session cannot decrypt a bucket that uses your KMS key.

Before it saves the role, Orbitron checks that the role accepts your organization, and that it **refuses another one**. A trust policy without the `sub` condition is not saved.

To take the access back, delete the role or its trust policy in AWS. Disconnecting in Settings only makes Orbitron stop using it.

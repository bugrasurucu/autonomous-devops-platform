/**
 * LocalStack can only emulate part of what the AWS bundle creates (no ECS, ELB or RDS in the community image), so
 * jobs there apply the network, IAM, KMS and logging layer: this override turns the service layer off.
 */
export const LOCALSTACK_OVERRIDE = {
    name: 'localstack_override.tf',
    content: [
        '# Added by Orbitron for LocalStack runs only: the community emulator has no ECS, ELB or RDS,',
        '# so only the network, IAM, KMS and logging resources are created there.',
        'variable "deploy_services" {',
        '  default = false',
        '}',
        '',
    ].join('\n'),
};

export function localstackFiles(files: Array<{ name: string; content: string }>): Array<{ name: string; content: string }> {
    return [...files.filter((f) => f.name !== LOCALSTACK_OVERRIDE.name), LOCALSTACK_OVERRIDE];
}

import { schemaOf } from './prisma.service';

describe('schemaOf', () => {
    it('reads the schema parameter of a database URL', () => {
        expect(schemaOf('postgresql://u:p@db:5432/orbitron?schema=tenant_a')).toBe('tenant_a');
        expect(schemaOf('postgresql://u:p@db:5432/orbitron?sslmode=require&schema=public')).toBe('public');
    });

    it('leaves the default schema to Postgres when there is none', () => {
        expect(schemaOf('postgresql://u:p@db:5432/orbitron')).toBeUndefined();
        expect(schemaOf('postgresql://u:p@db:5432/orbitron?schema=')).toBeUndefined();
        expect(schemaOf(undefined)).toBeUndefined();
        expect(schemaOf('not a url')).toBeUndefined();
    });
});

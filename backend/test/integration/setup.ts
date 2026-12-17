// The Kubernetes client ships ESM only; integration tests never touch a cluster.
jest.mock('@kubernetes/client-node', () => ({}));

if (!process.env.DATABASE_URL) {
    throw new Error(
        'Integration tests need DATABASE_URL pointing at a THROW-AWAY PostgreSQL database (all tables are wiped).\n' +
            'Example: docker run -d -e POSTGRES_PASSWORD=test -e POSTGRES_USER=test -e POSTGRES_DB=orbitron_test -p 127.0.0.1:55432:5432 postgres:16-alpine\n' +
            '         DATABASE_URL=postgresql://test:test@127.0.0.1:55432/orbitron_test npm run test:integration',
    );
}
if (!/(localhost|127\.0\.0\.1)/.test(process.env.DATABASE_URL) || !/test/i.test(process.env.DATABASE_URL)) {
    throw new Error('Refusing to run: DATABASE_URL must be a local database whose URL contains "test" (tables are truncated).');
}

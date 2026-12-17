import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { LoginDto, RegisterDto } from './auth.dto';

const check = async (cls: any, body: object) => validate(plainToInstance(cls, body));

describe('auth DTOs', () => {
    it('accepts a valid registration', async () => {
        expect(await check(RegisterDto, { email: 'a@b.co', password: 'longenough1', name: 'A' })).toHaveLength(0);
    });
    it('rejects bad email, short password and oversized name', async () => {
        expect((await check(RegisterDto, { email: 'nope', password: 'x' })).length).toBeGreaterThanOrEqual(2);
        expect(await check(RegisterDto, { email: 'a@b.co', password: 'longenough1', name: 'n'.repeat(101) })).not.toHaveLength(0);
    });
    it('rejects non-string password (NoSQL/object injection shape)', async () => {
        expect(await check(LoginDto, { email: 'a@b.co', password: { $ne: '' } })).not.toHaveLength(0);
    });
    it('allows optional totpCode on login', async () => {
        expect(await check(LoginDto, { email: 'a@b.co', password: 'pw', totpCode: '123456' })).toHaveLength(0);
    });
});

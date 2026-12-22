import { EventsGateway } from './events.gateway';

function setup() {
    const jwt = {
        verify: jest.fn((t: string) => {
            if (t !== 'good') throw new Error('bad');
            return { sub: 'u1' };
        }),
    };
    const gateway = new EventsGateway(jwt as any);
    const emit = jest.fn();
    const to = jest.fn((_room: string) => ({ emit }));
    gateway.server = { to } as any;
    const client = (token?: string) =>
        ({ id: 's1', handshake: { auth: { token }, query: {} }, emit: jest.fn(), disconnect: jest.fn(), join: jest.fn() }) as any;
    return { gateway, client, emit, to };
}

describe('EventsGateway', () => {
    it('joins a signed-in socket to its own room only', async () => {
        const { gateway, client } = setup();
        const c = client('good');
        await gateway.handleConnection(c);
        expect(c.join.mock.calls).toEqual([['user:u1']]);
        expect(c.disconnect).not.toHaveBeenCalled();
        expect(() => gateway.handleDisconnect(c)).not.toThrow();
    });

    it.each([undefined, 'forged'])('disconnects a socket with token %s', async (token) => {
        const { gateway, client } = setup();
        const c = client(token);
        await gateway.handleConnection(c);
        expect(c.join).not.toHaveBeenCalled();
        expect(c.disconnect).toHaveBeenCalled();
    });

    it("sends an event to its user's room without the user id", () => {
        const { gateway, to, emit } = setup();
        gateway.handleDeploymentUpdated({ userId: 'u2', deployId: 'd1' });
        expect(to).toHaveBeenCalledWith('user:u2');
        expect(emit).toHaveBeenCalledWith('DEPLOYMENT_UPDATED', { deployId: 'd1' });
    });
});

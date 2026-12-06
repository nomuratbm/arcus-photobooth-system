import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  sendWebSocketNotification,
  notifySessionResult,
  resetWebSocketClient,
} from '../src/websocket.js';
import {
  ApiGatewayManagementApiClient,
  GoneException,
} from '@aws-sdk/client-apigatewaymanagementapi';

vi.mock('@aws-sdk/client-apigatewaymanagementapi', async () => {
  const actual = await vi.importActual<any>('@aws-sdk/client-apigatewaymanagementapi');
  return {
    ...actual,
    ApiGatewayManagementApiClient: vi.fn(),
    PostToConnectionCommand: vi.fn((args) => ({ ...args, _type: 'PostToConnectionCommand' })),
  };
});

describe('WebSocket Notifications', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWebSocketClient();
  });

  it('sends message to connection successfully', async () => {
    const mockSend = vi.fn().mockResolvedValue({});
    (ApiGatewayManagementApiClient as any).mockImplementation(() => ({
      send: mockSend,
    }));

    const success = await sendWebSocketNotification(
      'https://api.example.com/dev',
      'conn-123',
      { status: 'done', key: 'final/photo-abc.jpg' }
    );

    expect(success).toBe(true);
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({
        ConnectionId: 'conn-123',
      })
    );
  });

  it('gracefully handles GoneException (410) and returns false', async () => {
    const goneError = new Error('Client disconnected') as any;
    goneError.name = 'GoneException';
    goneError.$metadata = { httpStatusCode: 410 };

    const mockSend = vi.fn().mockRejectedValue(goneError);
    (ApiGatewayManagementApiClient as any).mockImplementation(() => ({
      send: mockSend,
    }));

    const success = await sendWebSocketNotification(
      'https://api.example.com/dev',
      'conn-gone',
      { status: 'done', key: 'final/photo-abc.jpg' }
    );

    expect(success).toBe(false);
  });

  it('rethrows unexpected network or server errors', async () => {
    const internalError = new Error('InternalServerError');
    const mockSend = vi.fn().mockRejectedValue(internalError);
    (ApiGatewayManagementApiClient as any).mockImplementation(() => ({
      send: mockSend,
    }));

    await expect(
      sendWebSocketNotification('https://api.example.com/dev', 'conn-123', {
        status: 'error',
        message: 'Something went wrong',
      })
    ).rejects.toThrow('InternalServerError');
  });

  it('uses the latest connection and preserves schemaVersion in the durable result', async () => {
    const photoId = 'a1b2c3d4-e5f6-4a1b-8c2d-3e4f5a6b7c8d';
    const message = { schemaVersion: 2 as const, status: 'done' as const, key: `final/${photoId}.jpg`, verdict: 'nice' as const };
    const ddbClient = { send: vi.fn().mockResolvedValue({ Item: { photoId, schemaVersion: 2,
      status: 'done', finalKey: message.key, verdict: 'nice', ttl: 1700003600, connectionId: 'reconnected' } }) };
    const wsClient = { send: vi.fn().mockResolvedValue({}) };
    const options = { tableName: 'table', wsEndpoint: 'https://api.example.com/dev', photoId,
      message, nowMs: 1700000000000, ddbClient, wsClient };
    expect(await notifySessionResult(options)).toEqual({ delivered: true, connectionId: 'reconnected' });
    expect(ddbClient.send.mock.calls[0][0].input.ConsistentRead).toBe(true);
    const sent = wsClient.send.mock.calls[0][0].input;
    expect(sent.ConnectionId).toBe('reconnected');
    expect(JSON.parse(Buffer.from(sent.Data).toString())).toEqual(message);
    wsClient.send.mockRejectedValueOnce({ name: 'GoneException' });
    expect(await notifySessionResult(options)).toEqual({ delivered: false, reason: 'gone' });
    wsClient.send.mockRejectedValueOnce(new Error('unavailable'));
    await expect(notifySessionResult(options)).rejects.toThrow('unavailable');
  });

  it('returns false immediately if connectionId or endpoint is empty', async () => {
    const res = await sendWebSocketNotification('', '', { status: 'done', key: 'final/a.jpg' });
    expect(res).toBe(false);
  });
});

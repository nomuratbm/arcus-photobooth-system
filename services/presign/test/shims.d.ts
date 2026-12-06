declare module "jpeg-js" {
  interface RawImageData {
    data: Buffer | Uint8Array;
    width: number;
    height: number;
  }

  interface EncodedImage {
    data: Buffer;
    width: number;
    height: number;
  }

  const jpeg: {
    encode(rawImageData: RawImageData, quality?: number): EncodedImage;
    decode(jpegData: Buffer | Uint8Array): RawImageData;
  };
  export default jpeg;
}

declare module "ws" {
  import type { IncomingMessage, Server } from "node:http";

  export class WebSocket {
    static readonly CONNECTING: 0;
    static readonly OPEN: 1;
    static readonly CLOSING: 2;
    static readonly CLOSED: 3;
    readonly readyState: number;
    send(data: string | Buffer): void;
    close(code?: number, reason?: string): void;
    terminate(): void;
    on(event: string, listener: (...args: any[]) => void): this;
  }

  export class WebSocketServer {
    constructor(options: { server?: Server; port?: number });
    on(
      event: "connection",
      listener: (socket: WebSocket, request: IncomingMessage) => void,
    ): this;
    close(callback?: (err?: Error) => void): void;
  }
}

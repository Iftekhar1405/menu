import "../config/load-dotenv";
import type { INestApplication, Type } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { AddressInfo } from "node:net";
import { AppModule } from "../app.module";

/** The whole API on a free port: real guards, real interceptors, real SQL. */
export class TestApi {
  private constructor(
    readonly app: INestApplication,
    private readonly base: string,
  ) {}

  static async start(extra: { controllers?: Type[] } = {}): Promise<TestApi> {
    const module = await Test.createTestingModule({
      imports: [AppModule],
      controllers: extra.controllers ?? [],
    }).compile();
    const app = module.createNestApplication({ logger: ["error"] });
    await app.listen(0, "127.0.0.1");
    return new TestApi(app, `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`);
  }

  async call(
    method: string,
    path: string,
    opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<{ status: number; body: any }> {
    const res = await fetch(this.base + path, {
      method,
      headers: {
        "content-type": "application/json",
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        ...opts.headers,
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  stop() {
    return this.app.close();
  }
}

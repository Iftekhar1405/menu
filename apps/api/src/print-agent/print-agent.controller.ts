import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Req } from "@nestjs/common";
import {
  claimJobSchema,
  printerSchema,
  printerStates,
  resultSchema,
  type ClaimJobInput,
  type PrinterInput,
  type ResultBody,
} from "@menu/shared";
import { ZodBody } from "../common/zod.pipe";
import { DeviceRoute, type DeviceRequest } from "./device.guard";
import { JobsService } from "./jobs.service";

const versionIn = (header?: string) => (header && /^[\w.+-]{1,32}$/.test(header) ? header : null);

/**
 * What a paired machine may do, and all it may do.
 *
 * The version is in the path because an installed app outlives a deploy: a
 * PC switched off for a month comes back speaking the old one.
 */
@Controller("print-agent/v1")
@DeviceRoute()
export class PrintAgentController {
  constructor(private readonly jobs: JobsService) {}

  @Get("jobs")
  list(
    @Req() req: DeviceRequest,
    @Headers("x-app-version") version?: string,
    @Headers("x-printer-state") state?: string,
    @Headers("x-update-version") update?: string,
  ) {
    return this.jobs.list(req.device, {
      appVersion: versionIn(version),
      pendingVersion: versionIn(update),
      printerState: printerStates.find((s) => s === state) ?? null,
    });
  }

  @Post("claims")
  @HttpCode(200)
  claim(@Req() req: DeviceRequest, @Body(new ZodBody(claimJobSchema)) body: ClaimJobInput) {
    return this.jobs.claim(req.device, body.eventId);
  }

  @Post("claims/:id/result")
  @HttpCode(204)
  async result(
    @Req() req: DeviceRequest,
    @Param("id") id: string,
    @Body(new ZodBody(resultSchema)) body: ResultBody,
  ) {
    await this.jobs.report(req.device, id, body);
  }

  @Post("print-again")
  @HttpCode(204)
  async printAgain(
    @Req() req: DeviceRequest,
    @Body(new ZodBody(claimJobSchema)) body: ClaimJobInput,
  ) {
    await this.jobs.printAgain(req.device, body.eventId);
  }

  @Put("printer")
  @HttpCode(204)
  async printer(@Req() req: DeviceRequest, @Body(new ZodBody(printerSchema)) body: PrinterInput) {
    await this.jobs.setPrinter(req.device, body);
  }

  @Post("test")
  @HttpCode(200)
  test(@Req() req: DeviceRequest) {
    return this.jobs.test(req.device);
  }
}

import { Controller, Get, Headers, Req } from "@nestjs/common";
import { printerStates } from "@menu/shared";
import { DeviceRoute, type DeviceRequest } from "./device.guard";
import { JobsService } from "./jobs.service";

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
  ) {
    return this.jobs.list(req.device, {
      appVersion: version && /^[\w.+-]{1,32}$/.test(version) ? version : null,
      printerState: printerStates.find((s) => s === state) ?? null,
    });
  }
}

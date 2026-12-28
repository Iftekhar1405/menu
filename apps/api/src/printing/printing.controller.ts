import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Put } from "@nestjs/common";
import { stationRenameSchema, type StationRenameInput } from "@menu/shared";
import { CurrentUser } from "../common/decorators";
import { ZodBody } from "../common/zod.pipe";
import type { RequestUser } from "../auth/jwt.strategy";
import { StationsService } from "./stations.service";

/**
 * The shop's printer PCs, for the people who look after them.
 *
 * Nothing here prints. A machine is added by typing a code into the app (see
 * print-agent/pairing.controller.ts) and speaks for itself from then on.
 */
@Controller("businesses/:bid/stations")
export class PrintingController {
  constructor(private readonly stations: StationsService) {}

  @Get()
  list(@CurrentUser() user: RequestUser, @Param("bid") bid: string) {
    return this.stations.list(user.id, bid);
  }

  @Patch(":sid")
  rename(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("sid") sid: string,
    @Body(new ZodBody(stationRenameSchema)) body: StationRenameInput,
  ) {
    return this.stations.rename(user.id, bid, sid, body.name);
  }

  @Put(":sid/bills")
  @HttpCode(204)
  async bills(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("sid") sid: string,
  ) {
    await this.stations.printBillsOn(user.id, bid, sid);
  }

  @Delete(":sid")
  @HttpCode(204)
  async revoke(
    @CurrentUser() user: RequestUser,
    @Param("bid") bid: string,
    @Param("sid") sid: string,
  ) {
    await this.stations.revoke(user.id, bid, sid);
  }
}

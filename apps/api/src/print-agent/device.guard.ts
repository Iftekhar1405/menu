import {
  CallHandler,
  CanActivate,
  ExecutionContext,
  GoneException,
  Injectable,
  NestInterceptor,
  UnauthorizedException,
  UseGuards,
  UseInterceptors,
  applyDecorators,
} from "@nestjs/common";
import type { Request } from "express";
import { Observable, firstValueFrom, from } from "rxjs";
import { Public } from "../common/decorators";
import { PrismaService } from "../prisma/prisma.service";
import { TenantContext } from "../prisma/tenant-context";
import { sha256 } from "./secrets";

/** A paired machine. Not a user, and never put where one is expected. */
export interface Device {
  stationId: string;
  businessId: string;
  ownerId: string;
}

export type DeviceRequest = Request & { device: Device; user?: unknown };

@Injectable()
export class DeviceGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<DeviceRequest>();
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (!token) throw new UnauthorizedException("This machine is not paired");

    const [found] = await this.prisma.db.$queryRaw<(Device & { revoked: boolean })[]>`
      SELECT station_id AS "stationId", business_id AS "businessId",
             owner_id AS "ownerId", revoked
      FROM find_print_device(${sha256(token)})`;
    if (!found) throw new UnauthorizedException("This machine is not paired");
    // 410 is the app's signal to forget its token and ask for a new code.
    if (found.revoked) throw new GoneException("This machine was removed");

    const { revoked: _, ...device } = found;
    req.device = device;
    return true;
  }
}

/**
 * Runs the request as the business's owner, so RLS applies to a machine as it
 * does to a person. The owner may have several businesses and RLS will allow
 * them all: every query must still name `device.businessId` itself.
 */
@Injectable()
export class DeviceInterceptor implements NestInterceptor {
  constructor(private readonly tenant: TenantContext) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const { device } = context.switchToHttp().getRequest<DeviceRequest>();
    return from(this.tenant.withTenant(device.ownerId, () => firstValueFrom(next.handle())));
  }
}

/** For machines only. Public to the staff guard, which knows nothing of them. */
export const DeviceRoute = () =>
  applyDecorators(Public(), UseGuards(DeviceGuard), UseInterceptors(DeviceInterceptor));

import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/auth.decorators.js';
import { CatalogRepository } from '../catalog/catalog.repository.js';
import { WaitingRoomService } from './waiting-room.service.js';

export const QUEUE_TOKEN_HEADER = 'x-queue-token';

/**
 * Applied to hold creation. When the event's waiting room is on, only admitted shoppers may
 * reserve stock; browsing and quoting stay open to everyone.
 */
@Injectable()
export class QueueAdmissionGuard implements CanActivate {
  constructor(
    private readonly catalog: CatalogRepository,
    private readonly waitingRoom: WaitingRoomService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const body: unknown = request.body;
    const eventId =
      typeof body === 'object' &&
      body !== null &&
      'eventId' in body &&
      typeof body.eventId === 'string'
        ? body.eventId
        : null;
    const event = eventId ? await this.catalog.findEvent(eventId) : null;
    if (!event || !request.customer) {
      // Unknown events are reported by request validation with the rest of the package.
      return true;
    }
    const token = request.header(QUEUE_TOKEN_HEADER);
    await this.waitingRoom.assertAdmitted(event, request.customer.id, token);
    return true;
  }
}

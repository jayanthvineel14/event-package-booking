import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AppConfig } from '../config/app-config.js';
import { Clock } from '../common/clock.js';
import { Database } from '../database/database.js';
import { migrate } from '../database/migrator.js';
import { seedDemoData } from '../seed/demo-seed.js';

/** Applies migrations and the optional demo seed before workers start and traffic is accepted. */
@Injectable()
export class StartupTasks implements OnModuleInit {
  private readonly logger = new Logger(StartupTasks.name);

  constructor(
    private readonly config: AppConfig,
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config.migrateOnStart) {
      const { applied } = await migrate(this.db.pool);
      if (applied.length > 0) {
        this.logger.log(`Applied migrations: ${applied.join(', ')}`);
      }
    }
    if (this.config.seedDemoData) {
      await seedDemoData(this.db, this.clock.now());
    }
  }
}

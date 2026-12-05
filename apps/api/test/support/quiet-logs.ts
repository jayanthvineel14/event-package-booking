import { Logger } from '@nestjs/common';

// Expected failures (declines, compensations) log warnings; keep test output readable.
Logger.overrideLogger(process.env['TEST_LOGS'] === 'true' ? ['log', 'warn', 'error'] : false);

import { Module } from '@nestjs/common';
import { CrashReporter } from './crash-reporter';

@Module({
  providers: [CrashReporter],
  exports: [CrashReporter],
})
export class CrashModule {}

#!/usr/bin/env node
import { Command } from 'commander';
import { validateCommand } from './commands/validate.js';
import { buildCommand } from './commands/build.js';
import { composeCommand } from './commands/compose.js';
import { indexCommand } from './commands/index-cmd.js';
import { deployCommand, rollbackCommand } from './commands/deploy.js';
import { integrateCommand } from './commands/integrate.js';
import { familiesCommand } from './commands/families.js';
import { lightsCommand } from './commands/lights.js';
import { footprintsCommand } from './commands/footprints.js';

const program = new Command();

program
  .name('pack-builder')
  .description('Map Assets build pipeline CLI')
  .version('0.1.0');

program.addCommand(validateCommand());
program.addCommand(buildCommand());
program.addCommand(composeCommand());
program.addCommand(indexCommand());
program.addCommand(deployCommand());
program.addCommand(rollbackCommand());
program.addCommand(integrateCommand());
program.addCommand(familiesCommand());
program.addCommand(lightsCommand());
program.addCommand(footprintsCommand());

program.parse();

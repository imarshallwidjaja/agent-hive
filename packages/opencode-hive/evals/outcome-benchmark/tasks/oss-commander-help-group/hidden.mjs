import { Command, Option } from './index.js';

const shortTaken = new Command();
shortTaken.option('-h, --hotel <name>');
shortTaken.addHelpOption(new Option('-h, --help', 'usage guide').helpGroup('Reference:'));
check(/Reference:\n *--help +usage guide/.test(shortTaken.helpInformation()), true);

const longTaken = new Command();
longTaken.option('--help <topic>');
longTaken.optionsGroup('More:');
longTaken.helpOption(true);
check(/More:\n *-h +display help/.test(longTaken.helpInformation()), true);

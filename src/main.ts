import { env } from './shared/config';

// One image, many processes: SERVICE picks what this container runs.
const service = env('SERVICE');
const [name, kind] = service.split('-');
if (name === 'sim') require(`./sim/${kind}`);
else require(`./services/${name}/${kind === 'worker' ? 'worker' : 'index'}`);

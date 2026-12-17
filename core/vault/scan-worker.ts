import { parentPort, workerData } from 'node:worker_threads';
import { scanVaultDisk } from './scanner';

// Pure read-only worker. Only the owner of the active session commits this report.
parentPort!.postMessage(scanVaultDisk(workerData.root, workerData.previous, workerData.known));

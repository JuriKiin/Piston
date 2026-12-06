import { Scene } from '@piston/Scene.js';
import { SceneRegistry } from '@piston/SceneRegistry.js';

// One scene: the AkariGame entity in scenes/akari.json handles the title, shop, loadout and the run itself.
SceneRegistry.register(new Scene({ id: 'akari', name: 'Akari', backgroundColor: '#000000' }));

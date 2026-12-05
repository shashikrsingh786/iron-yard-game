import type * as THREE from 'three';
import type { CharacterModel } from './CharacterModel.js';

export class AnimationController {
  public update(
    model: CharacterModel,
    dt: number,
    speed: number,
    crouch: boolean,
    _pitch: number,
    alive: boolean
  ): void {
    if (!alive) {
      model.root.rotation.x = -Math.PI / 2;
      return;
    }
    model.root.rotation.x = 0;

    const targetScaleY = crouch ? 0.68 : 1.0;
    model.root.scale.y += (targetScaleY - model.root.scale.y) * Math.min(1, 14 * dt);

    if (!model.mixer) return;
    model.mixer.update(dt);

    // Raise arms slightly into a tactical weapon-ready stance
    if (model.rightArmBone) {
      model.rightArmBone.rotation.x += 0.55;
      model.rightArmBone.rotation.z -= 0.25;
    }
    if (model.leftArmBone) {
      model.leftArmBone.rotation.x += 0.45;
      model.leftArmBone.rotation.z += 0.25;
    }

    let next: THREE.AnimationAction | undefined = model.actions.idle;
    if (speed > 6.3 && model.actions.run) {
      next = model.actions.run;
    } else if (speed > 0.6 && model.actions.walk) {
      next = model.actions.walk;
    }

    if (next && next !== model.activeAction) {
      model.activeAction?.fadeOut(0.15);
      next.reset().fadeIn(0.15).play();
      model.activeAction = next;
    }
  }
}

import * as THREE from 'three';

export class FPSCameraController {
  public yaw = 0;
  public pitch = 0;
  public sensitivity = 1.0;

  private visualKickPitch = 0;
  private visualKickYaw = 0;
  private visualKickRoll = 0;
  private currentFov = 75;
  private smoothEyeY: number | null = null;

  constructor(public readonly camera: THREE.PerspectiveCamera) {
    this.camera.rotation.order = 'YXZ';
  }

  public applyLookDelta(dx: number, dy: number, baseSens = 0.0021): void {
    const sens = baseSens * this.sensitivity;
    this.yaw -= dx * sens;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * sens, -1.42, 1.42);
  }

  public attachPointerLock(
    canvas: HTMLElement,
    isPlaying: () => boolean,
    isTouchMode: () => boolean = () => false
  ): () => void {
    const onMouseMove = (e: MouseEvent) => {
      if (isTouchMode() || document.pointerLockElement !== canvas || !isPlaying()) return;
      this.applyLookDelta(e.movementX, e.movementY);
    };

    const onClick = () => {
      if (isTouchMode()) return;
      if (isPlaying() && document.pointerLockElement !== canvas) {
        try {
          const maybePromise = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
          maybePromise?.catch?.(() => {});
        } catch {
          // Ignore pointer-lock errors in restricted frames
        }
      }
    };

    window.addEventListener('mousemove', onMouseMove);
    canvas.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('click', onClick);
    };
  }

  public addRecoil(pitchClimb: number, yawKick: number): void {
    // Controllable upward climb + subtle damped visual punch (no harsh 10Hz snap-back)
    this.pitch = THREE.MathUtils.clamp(this.pitch + pitchClimb * 0.65, -1.42, 1.42);
    this.yaw += yawKick * 0.45;
    this.visualKickPitch = Math.min(0.035, this.visualKickPitch + pitchClimb * 0.35);
    this.visualKickYaw += yawKick * 0.55;
  }

  /** Subtle directional screen flinch when hit; never shifts true aim (`pitch`/`yaw`). */
  public addDamagePunch(pitchKick: number, yawKick: number, rollKick: number): void {
    this.visualKickPitch = THREE.MathUtils.clamp(this.visualKickPitch + pitchKick, -0.06, 0.06);
    this.visualKickYaw = THREE.MathUtils.clamp(this.visualKickYaw + yawKick, -0.055, 0.055);
    this.visualKickRoll = THREE.MathUtils.clamp(this.visualKickRoll + rollKick, -0.055, 0.055);
  }

  public updateFPS(eyeX: number, eyeY: number, eyeZ: number, ads: boolean, dt: number): void {
    const decay = Math.exp(-16 * dt);
    this.visualKickPitch *= decay;
    this.visualKickYaw *= decay;
    this.visualKickRoll *= Math.exp(-14 * dt);

    if (this.smoothEyeY === null) this.smoothEyeY = eyeY;
    else this.smoothEyeY += (eyeY - this.smoothEyeY) * (1 - Math.exp(-20 * dt));

    this.camera.position.set(eyeX, this.smoothEyeY, eyeZ);
    this.camera.rotation.y = this.yaw + this.visualKickYaw;
    this.camera.rotation.x = THREE.MathUtils.clamp(this.pitch + this.visualKickPitch, -1.45, 1.45);
    this.camera.rotation.z = this.visualKickRoll;

    const targetFov = ads ? 56 : 75;
    this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-18 * dt));
    if (Math.abs(this.camera.fov - this.currentFov) > 0.05) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }
  }

  public resetEyeSmoothing(): void {
    this.smoothEyeY = null;
  }

  public updateSpectate(targetPos: THREE.Vector3, dt: number): void {
    const dist = 5.5;
    const desired = new THREE.Vector3(
      targetPos.x + Math.sin(this.yaw) * dist,
      targetPos.y + 2.4,
      targetPos.z + Math.cos(this.yaw) * dist
    );
    this.camera.position.lerp(desired, 1 - Math.exp(-10 * dt));
    this.camera.lookAt(targetPos.x, targetPos.y + 1.3, targetPos.z);
  }

  public updateMenuOrbit(elapsed: number): void {
    this.smoothEyeY = null;
    const r = 28;
    const a = elapsed * 0.12;
    this.camera.position.set(Math.cos(a) * r, 14, Math.sin(a) * r);
    this.camera.lookAt(0, 1.5, -4);
  }
}

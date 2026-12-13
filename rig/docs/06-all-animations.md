# Every animation type: phases, physics, timing, terrain

Timings are at 30 fps for an adult of about 1.75 m. Scale timing with sqrt(size) (a giant is slower, a child quicker) and with weight. Physics: g = 9.81 m/s^2.

## Physics you must respect
- Flight time T and apex height h of any jump: `h = g*T^2/8`, `T = sqrt(8h/g)`. 0.3 m -> 0.49 s (15 frames); 0.5 m -> 0.64 s (19 frames); 1.0 m -> 0.90 s (27 frames). A jump that hangs longer than this reads as floaty, unless it is meant to be stylised.
- In the air the centre of mass follows a parabola: constant horizontal speed, constant vertical deceleration. Limbs can move, but the pelvis arc must not. Check with a motion path on the pelvis.
- Take-off speed comes from the push: the deeper and faster the crouch, the higher the jump. A 0.4 m jump needs about a 0.2-0.3 m crouch.
- Landing absorbs the speed over the knee bend: stopping distance about 0.2-0.4 m for a 0.5 m drop. Stiff legs on landing look wrong and are painful.
- Momentum is conserved: a character cannot change direction in the air (except arms and legs swinging around the centre of mass).

## Jumps
Phases: anticipation (crouch 6-12 frames, arms back), take-off (extension 3-5 frames, arms swing up, heel then toe leave), ascent, apex (slow, legs tuck), descent (legs extend toward the ground, arms forward or up), contact (toes then heels on flat landings), absorption (8-15 frames, knees 60-90 degrees), recovery (10-20 frames).
- Standing vertical: two-foot take-off, 0.3-0.5 m, arms drive hard.
- Running jump / long jump: one-foot take-off, the body leans back slightly at the plant, flight 0.5-0.8 s, landing on both feet or into a run.
- Jump onto a ledge: the take-off point must be at the right distance; the feet tuck high to clear the edge; landing on the ledge is short and crouched. The terrain bake ramps the ground reference from take-off to landing height, so a flat jump clip lands on any ledge it can clear, and the parabola is kept exactly.
- Jump down / drop: almost no anticipation, the body leans forward, contact on the balls of the feet, deep absorption. Above about 1.5-2 m, absorb into a roll.
- Double jump (stylised): second impulse from nothing, so exaggerate the leg kick and the arm swing to sell it.

## Landings and falls
- Light landing: 6-8 frames of absorption. Heavy landing: one hand touches the ground, 15-25 frames.
- Roll: land, rotate over one shoulder diagonally (never on the head or the spine), come up on one knee, then stand. 20-30 frames.
- Fall without control: arms reach out, the body hits hip and shoulder first, a small bounce, then the body settles.
- On soft ground the landing sinks deeper and the feet come out more slowly; the bake adds the impact sink automatically (`impact_sink`).

## Crouch, sneak, crawl
- Crouch walk: pelvis 25-40 cm lower, shorter stride, slower cadence, torso forward, hands near the knees for balance.
- Sneak: heel-to-toe placement, long contact, weight tested before it is transferred, head low and steady.
- Crawl: hands and knees opposite pairs (left hand with right knee), the spine bends laterally. Prone crawl: elbows and knees, the pelvis rocks.

## Climbing and traversal
- Ladder: hands and feet alternate, three points of contact, the body stays close, about 0.8-1.2 s per rung pair.
- Wall climb and grab: reach, grip (fingers curl over the edge), pull with the arms while the feet push, the hips come close to the wall.
- Mantle (vault up onto a ledge): hands plant, the body pulls up, one knee comes onto the ledge, then the stand. Pelvis path is an arc over the edge.
- Vault over an obstacle: plant one or two hands, the hips pass over the hands, the legs swing to the side or through.
- Hanging and shimmy: the body hangs below the hands, it swings slightly with each move, the legs are relaxed.

## Calisthenics and athletic moves (body weight)
- Pull-up: dead hang, scapula depression first (shoulders down), elbows drive down and back, chin over the bar, controlled descent of 1.5-2 times the ascent time. Legs still or slightly forward. Avoid a kip unless intended.
- Muscle-up: a false grip or an explosive pull to the lower chest, a fast transition where the elbows come over the bar and the chest leans over, then a dip press-out. The transition is the shortest phase (3-6 frames) and the weakest point.
- Dips: shoulders lean forward a little, elbows to about 90 degrees, lockout at the top.
- Push-up: the body is a rigid plank, elbows about 45 degrees from the body, chest to a fist height above the ground.
- Handstand: stacked wrists, shoulders, hips and ankles; balance from fingertip pressure, with constant tiny corrections. Never fully frozen.
- Front lever / planche: straight body, scapula locked; hold with micro tremor and breathing, not a still pose.
- The hands are the contacts: plant them on the bar or on the ground exactly as you would feet (no sliding), the grip closes around the bar.

## Combat and actions
- Attack: anticipation, which tells the player the attack is coming (longer for heavy attacks: 8-20 frames), a fast strike (2-5 frames), follow-through with overshoot, then recovery, which can be cancelled in gameplay.
- Punch: power comes from the back foot, through hip rotation, then the shoulder, then the fist. The rear heel lifts and pivots.
- Kick: the support foot pivots, the hips turn over, the arms balance on the opposite side.
- Weapon swing: the weight of the weapon drives the timing: heavy weapons start slowly and pull the body through.
- Hit reaction: the direction of the hit drives the motion, the head lags, then a quick recovery or stagger steps (re-plant the feet). Additive layers allow variety.
- Death: no long stylised drop: knees buckle, the body collapses in segments (knees, hips, torso, head), with a small bounce. Ragdoll blend in the engine.
- Block / dodge: dodges keep the eyes on the target; a dodge roll follows the roll rules.

## Everyday and NPC actions
- Sit down: look at the seat, back to the seat, weight back, hands on the knees or the armrest, controlled descent; standing up: lean forward first (nose over toes), then push.
- Pick up: bend the knees for heavy objects (lift with the legs), a straight back; light objects with a hip hinge. The object weight shows in the speed and the effort.
- Carry: the body leans away from a heavy object, and the opposite arm lifts for balance.
- Push / pull: lean into the object, feet behind the hips, short steps, slow start (static friction), then a steady speed.
- Open a door, talk, point, wave: lead with the eyes and the head, gestures start from the shoulder, hands relaxed.
- Idle: weight shifts, breathing, blinks, glances, occasional fidgets (scratch, adjust clothes) every 10-30 s, never in sync across NPCs.

## Swimming and water
- Wading in water: high knees, slow cadence, arms up for balance; deeper water = slower everything. The terrain profile `water` gives a 4 cm sink at the bottom.
- Swimming: the body is horizontal, the head breathes to the side (front crawl), the legs kick from the hips. Treading water: slow sculling hands, a cycling kick.

## Transitions and the game layer
- Every clip starts and ends on a pose that blends: idle-compatible or locomotion-compatible.
- Separate in-place clips and root motion clips. Jumps and attacks with displacement are usually root motion; locomotion cycles are in place for blend spaces.
- Additive clips (breathing, hits, aim offsets, lean) on top of base layers.
- Mark frames for gameplay: contact, hit frame, cancel window, take-off and landing (exported by the terrain bake as `takeoff` / `land` events).

## Ground and contacts for every type
| Animation | Contacts to keep planted | Terrain bake |
|---|---|---|
| Walk, run, sneak, crouch | feet | yes, feet |
| Jump, drop, run flight | feet at take-off and landing | yes: ballistic ramp, impact sink, events |
| Idle, talk, combat stance | feet | yes: feet stay on slopes |
| Climb, ladder, mantle, vault | hands and feet on holds | feet only; key the hands on the holds |
| Crawl, push-up, handstand | hands, knees, feet | feet only; hands keyed by hand |
| Sit, kneel, lie down | pelvis, knees, hands | key them by hand with IK on the surface |
| Swim | none | no |

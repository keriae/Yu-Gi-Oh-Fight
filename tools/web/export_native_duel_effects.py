#!/usr/bin/env python3
"""Export the publisher textures used by card affordances and battle feedback.

The Unity particle prefabs remain the source of colours, sizes and timing;
this deliberately exports only the small texture subset used by the web port.
"""
import hashlib
import json

import UnityPy

from shared.paths import ROOT, WEB_CLIENT

SOURCE = ROOT / 'vendor/MDPro3-mac/StandaloneOSX/MasterDuel/Effects'
OUT = WEB_CLIENT / 'assets/mac-duel-effects'
TEXTURES = {
    'highlight-edge': ('Hitghlight/fxp_HL_SPsom_001', 'EfDuelHighlight00_01_01'),
    'highlight-mask': ('Hitghlight/fxp_HL_SPsom_001', 'EfDuelHighlight00_01_02'),
    'highlight-noise': ('Hitghlight/fxp_HL_SPsom_001', 'sf_noise_clouds_02'),
    'attack-chevron': ('Other/fxp_atk_select_arrow_001', 'fxt_Arrow_002'),
    'attack-line': ('Other/fxp_atk_select_arrow_001', 'fxt_Arrow_003'),
    'attack-mask': ('Other/fxp_atk_select_arrow_001', 'fxt_msk_005'),
    'attack-flash': ('Attack/fxp_atklit_S2_001', 'cardFlash00'),
    'attack-flare': ('Attack/fxp_atklit_S2_001', 'fxt_fre_006'),
    'attack-light': ('Attack/fxp_atklit_S2_001', 'fxt_Trail_atklit_01'),
    'attack-dark': ('Attack/fxp_atkdak_S2_001', 'fxt_Trail_atkdak_01'),
    'attack-fire': ('Attack/fxp_atkfie_S2_001', 'fxt_Trail_atkfie_01'),
    'attack-earth': ('Attack/fxp_atkeah_S2_001', 'fxt_Trail_atkeah_01'),
    'attack-water': ('Attack/fxp_atkwtr_S2_001', 'fxt_Trail_atkwtr_01'),
    'attack-wind': ('Attack/fxp_atkwid_S2_001', 'fxt_Trail_atkwin_01'),
    'effect-negated': ('Buff/fxp_bff_disable_001', 'EfCardFlash01'),
    'effect-active': ('Buff/fxp_bff_active_001', 'EFF_flrcmn_03b_TEX'),
}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    bundles = {}
    records = []
    for name, (bundle, texture_name) in TEXTURES.items():
        if bundle not in bundles:
            bundles[bundle] = UnityPy.load(str(SOURCE / bundle))
        obj = next(obj for obj in bundles[bundle].objects
                   if obj.type.name == 'Texture2D' and obj.read().m_Name == texture_name)
        image = obj.read().image.convert('RGBA')
        path = OUT / (name + '.png')
        image.save(path, optimize=True)
        records.append(dict(name=name, path=path.name, object_name=texture_name,
                            source_bundle=str((SOURCE / bundle).relative_to(ROOT)),
                            object_id=str(obj.path_id), width=image.width, height=image.height,
                            sha256=hashlib.sha256(path.read_bytes()).hexdigest()))
        print(f'Exported {name}: {image.width}x{image.height}', flush=True)
    manifest = dict(schema=1, source='MDPro3 publisher MasterDuel effect bundles',
                    implementation_source='MDPro3 release 72fb92ad GameCard.CreateButtons/AdjustHighlight; DuelBGManager.ShowAttackLine; DuelMessage.GameMessage_Battle',
                    highlight=dict(depth_test=True, face_offset=-0.05, noise_speed=[0.1, -0.1],
                                   effect_color='#F5B44E', ordinary_color='#005AFF'),
                    attack_line=dict(width=2, heights=[5, 5.8, 6.3, 6.5, 6.5, 6.5, 6.3, 5.8, 5]),
                    items=records)
    (OUT / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, separators=(',', ':')) + '\n')


if __name__ == '__main__':
    main()

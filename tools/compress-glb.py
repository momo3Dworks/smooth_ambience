# Comprime el modelo de la cueva con Draco usando el exportador glTF de Blender (no hay texturas, así que KTX2 no aplica).
#   blender -b --python tools/compress-glb.py -- exports/cave_corridor_custom.glb src/models/cave_corridor.glb
# Sólo conserva los objetos "cave" y "corridor" (posiciones y normales); las estalactitas se generan por código.
import bpy, sys
src, dst = sys.argv[sys.argv.index('--') + 1:]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
for o in list(bpy.data.objects):
    if o.name not in ('cave', 'corridor'):
        bpy.data.objects.remove(o, do_unlink=True)
for o in bpy.data.objects:
    o.data.materials.clear()
bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB', export_materials='NONE', export_texcoords=False, export_normals=True,
    export_yup=True, export_apply=False, export_animations=False,
    export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=10,
    export_draco_position_quantization=14, export_draco_normal_quantization=10)

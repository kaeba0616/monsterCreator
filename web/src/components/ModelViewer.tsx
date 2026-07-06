import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { fileUrl } from '../api'
import type { Job } from '../types'

export default function ModelViewer({ job }: { job: Job }) {
  const mountRef = useRef<HTMLDivElement>(null)
  const mixerRef = useRef<THREE.AnimationMixer | null>(null)
  const clipsRef = useRef<THREE.AnimationClip[]>([])
  const [clips, setClips] = useState<string[]>([])
  const [active, setActive] = useState('')
  const [failed, setFailed] = useState(false)
  const gltfName = job.outputs.gltf

  useEffect(() => {
    if (!gltfName || failed || !mountRef.current) return
    const mount = mountRef.current
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(45, mount.clientWidth / mount.clientHeight, 0.1, 1000)
    camera.position.set(28, 20, -36)
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true })
    renderer.setPixelRatio(window.devicePixelRatio)
    renderer.setSize(mount.clientWidth, mount.clientHeight)
    mount.appendChild(renderer.domElement)

    scene.add(new THREE.AmbientLight(0xffffff, 1.6))
    const dir = new THREE.DirectionalLight(0xffffff, 1.2)
    dir.position.set(-30, 40, -30)
    scene.add(dir)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.target.set(0, 6, 0)
    controls.enableDamping = true

    const clock = new THREE.Clock()
    let disposed = false

    new GLTFLoader().load(
      fileUrl(job.id, gltfName),
      (gltf) => {
        if (disposed) return
        gltf.scene.traverse((o) => {
          const mesh = o as THREE.Mesh
          if (!mesh.isMesh) return
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
          for (const mat of mats as THREE.MeshStandardMaterial[]) {
            if (mat.map) {
              mat.map.magFilter = THREE.NearestFilter
              mat.map.minFilter = THREE.NearestFilter
              mat.map.needsUpdate = true
            }
          }
        })
        scene.add(gltf.scene)
        const mixer = new THREE.AnimationMixer(gltf.scene)
        mixerRef.current = mixer
        clipsRef.current = gltf.animations
        setClips(gltf.animations.map(a => a.name))
        if (gltf.animations[0]) {
          mixer.clipAction(gltf.animations[0]).play()
          setActive(gltf.animations[0].name)
        }
      },
      undefined,
      () => setFailed(true),
    )

    let raf = 0
    const animate = () => {
      raf = requestAnimationFrame(animate)
      mixerRef.current?.update(clock.getDelta())
      controls.update()
      renderer.render(scene, camera)
    }
    animate()

    const ro = new ResizeObserver(() => {
      camera.aspect = mount.clientWidth / mount.clientHeight
      camera.updateProjectionMatrix()
      renderer.setSize(mount.clientWidth, mount.clientHeight)
    })
    ro.observe(mount)

    return () => {
      disposed = true
      cancelAnimationFrame(raf)
      ro.disconnect()
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh
        if (!mesh.isMesh) return
        mesh.geometry?.dispose()
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
        for (const mat of mats as THREE.MeshStandardMaterial[]) {
          mat.map?.dispose()
          mat.dispose()
        }
      })
      controls.dispose()
      renderer.dispose()
      mount.removeChild(renderer.domElement)
      mixerRef.current = null
      clipsRef.current = []
    }
  }, [job.id, gltfName, failed])

  const selectClip = (name: string) => {
    const mixer = mixerRef.current
    const clip = clipsRef.current.find(c => c.name === name)
    if (!mixer || !clip) return
    mixer.stopAllAction()
    mixer.clipAction(clip).play()
    setActive(name)
  }

  if (!gltfName || failed) {
    return (
      <div className="min-h-72 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-center">
        <p className="text-sm text-zinc-500">{failed ? '모델 로드 실패' : '완료되면 3D 미리보기가 표시됩니다'}</p>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <div ref={mountRef} className="h-72 rounded-xl bg-zinc-950 border border-zinc-800 overflow-hidden" />
      {clips.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {clips.map(name => (
            <button
              key={name}
              onClick={() => selectClip(name)}
              className={`text-xs px-2.5 py-1 rounded-full border ${
                active === name
                  ? 'bg-violet-600 border-violet-500'
                  : 'bg-zinc-800 border-zinc-700 hover:border-zinc-500'
              }`}
            >
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

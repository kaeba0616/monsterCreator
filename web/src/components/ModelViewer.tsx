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
    const FOV = 45
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(FOV, mount.clientWidth / mount.clientHeight, 0.01, 1000)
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

    // glTF 익스포트 스케일(Blockbench는 1/16)에 무관하게 모델을 화면에 꽉 채운다.
    // 바운딩 스피어 반지름으로 카메라 거리를 계산하고, idle 이외 모션(점프 등)이
    // 프레임을 벗어나지 않도록 여유 배수를 둔다.
    const frameModel = (obj: THREE.Object3D) => {
      const box = new THREE.Box3().setFromObject(obj)
      if (box.isEmpty()) return
      const sphere = box.getBoundingSphere(new THREE.Sphere())
      const center = sphere.center
      const radius = Math.max(sphere.radius, 1e-4)
      const PADDING = 1.9
      const dist = (radius / Math.sin((FOV * Math.PI) / 180 / 2)) * PADDING
      const viewDir = new THREE.Vector3(0.55, 0.42, -0.72).normalize()
      camera.position.copy(center).addScaledVector(viewDir, dist)
      camera.near = Math.max(dist / 100, 0.001)
      camera.far = dist * 100
      camera.updateProjectionMatrix()
      controls.target.copy(center)
      controls.update()
    }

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
        frameModel(gltf.scene)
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

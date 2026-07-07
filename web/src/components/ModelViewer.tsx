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
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const controlsRef = useRef<OrbitControls | null>(null)
  const modelRef = useRef<THREE.Object3D | null>(null)
  const frameModelRef = useRef<((obj: THREE.Object3D) => void) | null>(null)
  const [clips, setClips] = useState<string[]>([])
  const [active, setActive] = useState('')
  const [autoRotate, setAutoRotate] = useState(false)
  const [ready, setReady] = useState(false)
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
    controls.autoRotateSpeed = 2.2
    cameraRef.current = camera
    controlsRef.current = controls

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
      // 스크롤/버튼 줌이 모델을 파고들거나 놓치지 않도록 거리 한계를 건다
      controls.minDistance = radius * 1.1
      controls.maxDistance = dist * 2.5
      controls.update()
    }
    frameModelRef.current = frameModel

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
        modelRef.current = gltf.scene
        setReady(true)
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
      cameraRef.current = null
      controlsRef.current = null
      modelRef.current = null
      frameModelRef.current = null
      setReady(false)
      setAutoRotate(false)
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

  const toggleAutoRotate = () => {
    const controls = controlsRef.current
    if (!controls) return
    const next = !controls.autoRotate
    controls.autoRotate = next
    setAutoRotate(next)
  }

  // 카메라를 타깃 방향으로 factor배 이동(줌). min/max 거리 안에서 클램프.
  const dolly = (factor: number) => {
    const camera = cameraRef.current
    const controls = controlsRef.current
    if (!camera || !controls) return
    const offset = camera.position.clone().sub(controls.target)
    const len = THREE.MathUtils.clamp(offset.length() * factor, controls.minDistance, controls.maxDistance)
    offset.setLength(len)
    camera.position.copy(controls.target).add(offset)
    controls.update()
  }

  const resetView = () => {
    const controls = controlsRef.current
    if (controls?.autoRotate) {
      controls.autoRotate = false
      setAutoRotate(false)
    }
    if (modelRef.current) frameModelRef.current?.(modelRef.current)
  }

  if (!gltfName || failed) {
    return (
      <div className="min-h-72 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-center">
        <p className="text-sm text-zinc-500">{failed ? '모델 로드 실패' : '완료되면 3D 미리보기가 표시됩니다'}</p>
      </div>
    )
  }

  const toolBtn = 'w-8 h-8 flex items-center justify-center rounded-md text-sm leading-none bg-zinc-900/80 border border-zinc-700 hover:border-zinc-500 backdrop-blur-sm transition-colors'

  return (
    <div className="space-y-2">
      <div className="relative h-72 rounded-xl bg-zinc-950 border border-zinc-800 overflow-hidden">
        <div ref={mountRef} className="absolute inset-0" />
        {ready && (
          <div className="absolute top-2 right-2 flex flex-col gap-1.5">
            <button
              type="button"
              onClick={toggleAutoRotate}
              title="자동 회전"
              aria-pressed={autoRotate}
              className={`${toolBtn} ${autoRotate ? 'bg-violet-600/90 border-violet-500 text-white' : 'text-zinc-300'}`}
            >
              ⟳
            </button>
            <button type="button" onClick={() => dolly(0.85)} title="확대" className={`${toolBtn} text-zinc-300`}>＋</button>
            <button type="button" onClick={() => dolly(1 / 0.85)} title="축소" className={`${toolBtn} text-zinc-300`}>－</button>
            <button type="button" onClick={resetView} title="시점 리셋" className={`${toolBtn} text-zinc-300`}>⤢</button>
          </div>
        )}
      </div>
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

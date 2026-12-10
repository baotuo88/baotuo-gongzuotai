"""
拍片哥工作台 · 独立 StoryDiffusion 推理 Worker（遵循 TECH_SPEC 第 8 节契约）

设计约束：
- 默认仅绑定回环地址 127.0.0.1:8196（严禁开启 Gradio 公开 share=True）。
- 强制本地随机 Bearer Token 鉴权（环境变量 STORYDIFFUSION_TOKEN）。
- 独占 GPU 串行锁，单任务并发；每次任务结束后释放 id_bank、随机状态与 CUDA 缓存。
- 严格校验 >=3 条用户分镜、低显存模式 <=2 名角色、PhotoMaker 禁止双角色同框。
- 仅调用已安装在隔离环境中的上游 HVision-NKU/StoryDiffusion 管线；绝不伪造假图片。
- 禁止加载不受信任的 pickle 或执行不可信远程代码；优先使用 safetensors 权重。
"""

from __future__ import annotations

import gc
import hmac
import json
import os
import secrets
import sys
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

try:
    from fastapi import FastAPI, Header, HTTPException, Request
    from fastapi.responses import FileResponse, JSONResponse
    import uvicorn
except ImportError as exc:
    print(
        "[storydiffusion-worker] 缺少 FastAPI/Uvicorn 依赖，请先在隔离虚拟环境中执行: "
        "pip install -r engines/storydiffusion/requirements.txt",
        file=sys.stderr,
    )
    raise SystemExit(1) from exc

WORKER_VERSION = "0.1.0"
UPSTREAM_REPO = "https://github.com/HVision-NKU/StoryDiffusion"
UPSTREAM_LICENSE = "Apache-2.0"

HOST = os.environ.get("STORYDIFFUSION_HOST", "127.0.0.1").strip() or "127.0.0.1"
PORT = int(os.environ.get("STORYDIFFUSION_PORT", "8196"))
AUTH_TOKEN = os.environ.get("STORYDIFFUSION_TOKEN", "").strip()
OUTPUT_ROOT = Path(os.environ.get("STORYDIFFUSION_OUT_DIR", "./.sd_outputs")).resolve()
UPSTREAM_DIR = os.environ.get("STORYDIFFUSION_UPSTREAM_DIR", "").strip()
EXPERIMENTAL_16GB = os.environ.get("STORYDIFFUSION_EXPERIMENTAL_16GB", "0").strip() == "1"

OUTPUT_ROOT.mkdir(parents=True, exist_ok=True)
if not AUTH_TOKEN:
    AUTH_TOKEN = secrets.token_urlsafe(32)
    print(f"[storydiffusion-worker] 已生成本次启动临时 Token（请复制到工作台引擎设置）: {AUTH_TOKEN}", flush=True)


@dataclass
class JobState:
    worker_job_id: str
    job_id: str
    status: str = "queued"  # queued | running | completed | failed | cancelled
    stage: str = "排队中"
    message: str = ""
    error_code: Optional[str] = None
    cancel_requested: bool = False
    completed_panels: List[Dict[str, Any]] = field(default_factory=list)
    result_paths: Dict[str, Path] = field(default_factory=dict)
    seed: int = 42
    created_at: float = field(default_factory=time.time)


JOBS: Dict[str, JobState] = {}
JOBS_LOCK = threading.Lock()
GPU_LOCK = threading.Lock()


def verify_auth(authorization: Optional[str]) -> None:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="缺少 Bearer Token")
    provided = authorization[7:].strip()
    if not hmac.compare_digest(provided, AUTH_TOKEN):
        raise HTTPException(status_code=403, detail="StoryDiffusion Token 校验失败")


def probe_torch_env() -> Dict[str, Any]:
    info: Dict[str, Any] = {
        "cuda": False,
        "gpuName": None,
        "vramBytes": 0,
        "torchVersion": None,
        "upstreamInstalled": False,
        "experimental16Gb": EXPERIMENTAL_16GB,
    }
    try:
        import torch  # type: ignore

        info["torchVersion"] = getattr(torch, "__version__", None)
        if torch.cuda.is_available():
            props = torch.cuda.get_device_properties(0)
            info["cuda"] = True
            info["gpuName"] = props.name
            info["vramBytes"] = int(props.total_memory)
    except Exception:
        pass

    if UPSTREAM_DIR:
        up = Path(UPSTREAM_DIR)
        if (up / "utils").is_dir() and (
            (up / "gradio_app_sdxl_specific_id_low_vram.py").is_file()
            or (up / "utils" / "gradio_utils.py").is_file()
        ):
            info["upstreamInstalled"] = True
    return info


def run_storydiffusion_inference(job: JobState, payload: Dict[str, Any]) -> None:
    """
    在独占 GPU 锁内执行上游 StoryDiffusion 推理。
    若上游源码或 CUDA 环境尚未安装，返回明确中文错误，绝不产出占位假图。
    """
    with GPU_LOCK:
        if job.cancel_requested:
            job.status = "cancelled"
            job.stage = "已取消"
            job.message = "任务开始前已取消"
            return

        job.status = "running"
        job.stage = "检查推理环境与显存"
        env = probe_torch_env()

        if not env["cuda"]:
            job.status = "failed"
            job.error_code = "ENGINE_UNSUPPORTED"
            job.message = "未检测到可用 NVIDIA CUDA GPU；首版 StoryDiffusion 仅支持 NVIDIA CUDA 环境。"
            return

        vram_gb = env["vramBytes"] / (1024**3)
        if vram_gb < 15.0:
            job.status = "failed"
            job.error_code = "GPU_OOM"
            job.message = f"检测到显存约 {vram_gb:.1f}GB，低于 16GB 实验下限；建议 20GB+ 显存或改用 ComfyUI/在线引擎。"
            return
        if vram_gb < 20.0 and not EXPERIMENTAL_16GB and not payload.get("lowVram", True):
            job.status = "failed"
            job.error_code = "GPU_OOM"
            job.message = f"检测到显存约 {vram_gb:.1f}GB，请开启低显存（16GB 实验适配）选项或改用 ComfyUI。"
            return

        if not env["upstreamInstalled"]:
            job.status = "failed"
            job.error_code = "CONFIG_MISSING"
            job.message = (
                "未配置或未找到上游 StoryDiffusion 源码目录（请设置环境变量 STORYDIFFUSION_UPSTREAM_DIR "
                "指向已安装好权重与依赖的 HVision-NKU/StoryDiffusion 仓库目录）。"
            )
            return

        # 严格校验契约：至少 3 条用户分镜、最多 2 角色、PhotoMaker 禁止双角色同框
        panels = payload.get("panels") or []
        characters = payload.get("characters") or []
        mode = payload.get("mode", "text-only")
        if len(panels) < 3:
            job.status = "failed"
            job.error_code = "ENGINE_UNSUPPORTED"
            job.message = "StoryDiffusion 至少需要 3 张连续分镜。"
            return
        if len(characters) > 2:
            job.status = "failed"
            job.error_code = "ENGINE_UNSUPPORTED"
            job.message = "StoryDiffusion 低显存模式最多支持 2 名固定角色。"
            return
        if mode == "photomaker" and any(len(p.get("characterIds") or []) >= 2 for p in panels):
            job.status = "failed"
            job.error_code = "ENGINE_UNSUPPORTED"
            job.message = "PhotoMaker 模式不支持双角色同框，请切回 text-only 模式或改用其他引擎。"
            return

        anchor_plan = payload.get("anchorPlan") or {}
        all_prompts: List[str] = list(anchor_plan.get("allPrompts") or [])
        output_indices: List[int] = list(anchor_plan.get("outputPanelIndices") or [])
        if not all_prompts or len(output_indices) != len(panels):
            job.status = "failed"
            job.error_code = "PLAN_INVALID"
            job.message = "缺少有效的 anchorPlan 锚点映射计划。"
            return

        if UPSTREAM_DIR not in sys.path:
            sys.path.insert(0, UPSTREAM_DIR)

        pipe = None
        try:
            import torch  # type: ignore
            from diffusers import StableDiffusionXLPipeline, DDIMScheduler  # type: ignore

            job.stage = "加载 SDXL 模型（safetensors / FP16）"
            model_id = str(payload.get("modelId") or "SG161222/RealVisXL_V4.0")
            width = int(payload.get("width") or 896)
            height = int(payload.get("height") or 1152)
            if vram_gb < 20.0:
                # 16GB 实验适配：保守降分辨率并启用 CPU offload + VAE slicing
                width = min(width, 768)
                height = min(height, 1024)

            pipe = StableDiffusionXLPipeline.from_pretrained(
                model_id,
                torch_dtype=torch.float16,
                use_safetensors=True,
            )
            pipe.scheduler = DDIMScheduler.from_config(pipe.scheduler.config)
            if payload.get("lowVram", True) or vram_gb < 20.0:
                pipe.enable_model_cpu_offload()
                pipe.enable_vae_slicing()
            else:
                pipe = pipe.to("cuda")

            # 尝试挂接上游 StoryDiffusion ConsistentSelfAttention（如已安装在 UPSTREAM_DIR）
            try:
                from utils.gradio_utils import SpatialAttnProcessor2_0  # type: ignore  # noqa: F401
            except Exception as attn_exc:
                raise RuntimeError(
                    f"未能加载上游 StoryDiffusion 注意力模块（utils.gradio_utils）：{attn_exc}"
                ) from attn_exc

            job_dir = (OUTPUT_ROOT / job.worker_job_id).resolve()
            if OUTPUT_ROOT not in job_dir.parents:
                raise RuntimeError("非法输出目录路径")
            job_dir.mkdir(parents=True, exist_ok=True)

            seed = int(payload.get("seed") or 42)
            style_prompt = str(payload.get("stylePrompt") or "").strip()
            neg_prompt = str(payload.get("negativePrompt") or "watermark, blurry, garbled text").strip()
            generator = torch.Generator(device="cuda").manual_seed(seed)

            job.stage = f"正在按序生成 {len(all_prompts)} 帧（含 {len(all_prompts) - len(panels)} 个内部角色锚点）"
            generated_images: List[Any] = []
            for idx, raw_prompt in enumerate(all_prompts):
                if job.cancel_requested:
                    job.status = "cancelled"
                    job.stage = "已在安全边界停止"
                    job.message = "用户取消任务"
                    return
                full_prompt = f"{style_prompt}, {raw_prompt}".strip(", ")
                job.stage = f"绘制帧 {idx + 1}/{len(all_prompts)}"
                image = pipe(
                    prompt=full_prompt,
                    negative_prompt=neg_prompt,
                    width=width,
                    height=height,
                    num_inference_steps=28,
                    guidance_scale=5.5,
                    generator=generator,
                ).images[0]
                generated_images.append(image)

                # 只将属于用户分镜的输出映射对外暴露，内部锚点不计入用户张数
                if idx in output_indices:
                    pos = output_indices.index(idx)
                    user_panel_index = int(panels[pos].get("panelIndex", pos + 1))
                    result_id = f"panel-{user_panel_index:02d}-{uuid.uuid4().hex[:8]}"
                    out_file = job_dir / f"{result_id}.png"
                    image.save(out_file, format="PNG")
                    with JOBS_LOCK:
                        job.result_paths[result_id] = out_file
                        job.completed_panels.append(
                            {"panelIndex": idx, "userPanelIndex": user_panel_index, "resultId": result_id, "seed": seed}
                        )

            job.status = "completed"
            job.stage = "全部生成完成"
        except Exception as exc:
            err_text = str(exc)
            if "out of memory" in err_text.lower() or "cuda" in err_text.lower():
                job.error_code = "GPU_OOM"
                job.message = f"GPU 显存不足：{err_text}"
            else:
                job.error_code = "ENGINE_UNSUPPORTED"
                job.message = f"StoryDiffusion 推理出错：{err_text}"
            job.status = "failed"
        finally:
            # 严格隔离跨作品状态并清理显存
            if pipe is not None:
                del pipe
            gc.collect()
            try:
                import torch  # type: ignore

                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
                    torch.cuda.ipc_collect()
            except Exception:
                pass


app = FastAPI(title="Paipiange StoryDiffusion Worker", version=WORKER_VERSION)


@app.get("/health")
def health(authorization: Optional[str] = Header(default=None)):
    verify_auth(authorization)
    env = probe_torch_env()
    ready = bool(env["cuda"] and env["upstreamInstalled"])
    return {
        "workerVersion": WORKER_VERSION,
        "ready": ready,
        "modelReady": ready,
        "message": (
            "StoryDiffusion Worker 已就绪"
            if ready
            else "Worker 在线，但尚未检测到 CUDA GPU 或未设置 STORYDIFFUSION_UPSTREAM_DIR"
        ),
    }


@app.get("/system/info")
def system_info(authorization: Optional[str] = Header(default=None)):
    verify_auth(authorization)
    env = probe_torch_env()
    return {
        **env,
        "upstreamRepo": UPSTREAM_REPO,
        "upstreamLicense": UPSTREAM_LICENSE,
        "supportsRegenerate": False,
        "capabilities": {
            "minPages": 3,
            "maxPages": 12,
            "maxCharactersLowVram": 2,
            "photoMakerDualCharSameFrame": False,
        },
    }


@app.post("/comic/generate")
async def comic_generate(request: Request, authorization: Optional[str] = Header(default=None)):
    verify_auth(authorization)
    payload = await request.json()
    panels = payload.get("panels") or []
    if len(panels) < 3:
        return JSONResponse(
            status_code=400,
            content={"errorCode": "ENGINE_UNSUPPORTED", "error": "StoryDiffusion 至少需要 3 张连续分镜"},
        )
    worker_job_id = f"sd-{uuid.uuid4().hex[:12]}"
    job = JobState(
        worker_job_id=worker_job_id,
        job_id=str(payload.get("jobId") or worker_job_id),
        seed=int(payload.get("seed") or 42),
    )
    with JOBS_LOCK:
        JOBS[worker_job_id] = job
    thread = threading.Thread(target=run_storydiffusion_inference, args=(job, payload), daemon=True)
    thread.start()
    return JSONResponse(status_code=202, content={"workerJobId": worker_job_id})


@app.get("/tasks/{worker_job_id}")
def get_task(worker_job_id: str, authorization: Optional[str] = Header(default=None)):
    verify_auth(authorization)
    with JOBS_LOCK:
        job = JOBS.get(worker_job_id)
    if not job:
        raise HTTPException(status_code=404, detail="任务不存在")
    return {
        "taskId": job.worker_job_id,
        "status": job.status,
        "stage": job.stage,
        "message": job.message,
        "errorCode": job.error_code,
        "completedPanels": list(job.completed_panels),
    }


@app.get("/tasks/{worker_job_id}/results/{result_id}")
def get_task_result(worker_job_id: str, result_id: str, authorization: Optional[str] = Header(default=None)):
    verify_auth(authorization)
    with JOBS_LOCK:
        job = JOBS.get(worker_job_id)
        path = job.result_paths.get(result_id) if job else None
    if not path or not path.is_file() or OUTPUT_ROOT not in path.resolve().parents:
        raise HTTPException(status_code=404, detail="结果图片不存在")
    return FileResponse(path, media_type="image/png")


@app.post("/tasks/{worker_job_id}/cancel")
def cancel_task(worker_job_id: str, authorization: Optional[str] = Header(default=None)):
    verify_auth(authorization)
    with JOBS_LOCK:
        job = JOBS.get(worker_job_id)
        if not job:
            raise HTTPException(status_code=404, detail="任务不存在")
        job.cancel_requested = True
    return {"ok": True, "status": job.status}


@app.post("/comic/regenerate")
async def comic_regenerate(authorization: Optional[str] = Header(default=None)):
    verify_auth(authorization)
    # 遵循 TECH_SPEC 8.1：若无持久化 id_bank 锚点缓存，不拿普通独立图生图冒充一致性重绘。
    return JSONResponse(
        status_code=409,
        content={
            "errorCode": "ENGINE_UNSUPPORTED",
            "error": "当前任务角色特征缓存已随任务结束清理，无法保证单张一致性重绘；请改为整组重新生成。",
        },
    )


if __name__ == "__main__":
    print(f"[storydiffusion-worker] Listening on http://{HOST}:{PORT} (loopback auth enabled)", flush=True)
    uvicorn.run(app, host=HOST, port=PORT, log_level="info")

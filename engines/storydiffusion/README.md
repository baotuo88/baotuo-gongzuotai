# StoryDiffusion 独立推理 Worker（按需部署）

本目录提供拍片哥工作台「手绘漫画」Tab 接入 [HVision-NKU/StoryDiffusion](https://github.com/HVision-NKU/StoryDiffusion)（Apache-2.0）所需的独立 Python 推理服务，与宿主 npm 插件解耦，不会在 `npm install` 时下载 PyTorch 或几十 GB 权重。

## 硬件与限制说明

- **推荐配置**：Windows/Linux + NVIDIA CUDA 显卡 **20GB+ 显存**、30GB+ 系统内存（与上游低显存实测一致）。
- **16GB 显存（实验适配）**：可通过 `STORYDIFFUSION_EXPERIMENTAL_16GB=1` 启用低分辨率 + CPU offload + VAE slicing，但**不承诺所有场景稳定运行**，显存不足时请改用 ComfyUI 或在线图片 API。
- **Mac / 纯 CPU**：首版不作为验收目标。
- **分镜与角色限制**：至少 3 张分镜；低显存模式最多 2 名角色；PhotoMaker 模式不支持双角色同框。

## 手动部署步骤（隔离虚拟环境）

```powershell
# 1. 创建独立 Python 虚拟环境（建议 Python 3.10）
python -m venv D:\ai\storydiffusion-venv
D:\ai\storydiffusion-venv\Scripts\activate

# 2. 按本机 CUDA 版本安装 PyTorch 与 Worker 依赖
pip install torch==2.0.1+cu118 torchvision==0.15.2+cu118 --index-url https://download.pytorch.org/whl/cu118
pip install -r engines/storydiffusion/requirements.txt

# 3. 克隆上游 StoryDiffusion 仓库（Apache-2.0）并准备经许可核查的 SDXL safetensors 权重
git clone https://github.com/HVision-NKU/StoryDiffusion.git D:\ai\StoryDiffusion

# 4. 启动仅回环鉴权的 Worker（关闭公开 share）
$env:STORYDIFFUSION_UPSTREAM_DIR = "D:\ai\StoryDiffusion"
$env:STORYDIFFUSION_TOKEN = "请替换为你自己的随机强口令"
python engines/storydiffusion/worker.py
```

随后在拍片哥工作台「手绘漫画 → 引擎设置 → StoryDiffusion」中填入 `http://127.0.0.1:8196` 与对应 Token，点击「测试连接」验证。

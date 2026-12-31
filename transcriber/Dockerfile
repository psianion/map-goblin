# Speech to text for the bot's voice transcripts (see app.py). The model is not in the image: the
# first start puts it in the /models volume.
FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt ./
# The processor build of torch: it only converts the model once, and the full build is several GB.
RUN pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cpu \
  torch==2.11.0+cpu -r requirements.txt
ENV LD_LIBRARY_PATH=/usr/local/lib/python3.12/site-packages/nvidia/cublas/lib:/usr/local/lib/python3.12/site-packages/nvidia/cudnn/lib
COPY app.py ./
RUN useradd --create-home transcriber && mkdir /models && chown transcriber /models
USER transcriber
CMD ["python", "app.py"]

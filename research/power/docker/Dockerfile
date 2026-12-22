FROM python:3.12-slim@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
COPY requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt && rm /tmp/requirements.txt
COPY power_data.csv load_profiles.csv /data/
# Directories need search permission even when their files are read-only.
RUN chmod 0555 /data && chmod 0444 /data/power_data.csv /data/load_profiles.csv
USER 65534:65534
RUN test -r /data/power_data.csv && test -r /data/load_profiles.csv && test ! -w /data
WORKDIR /tmp
CMD ["python", "-B", "-u", "-"]

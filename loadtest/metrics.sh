#!/usr/bin/env sh
# Prints the metrics of the instance in a time window, from CloudWatch: CPU, CPU credits and
# network. The credits matter on a t3 instance: when they run out, the CPU is throttled (or
# surplus credits are charged, in unlimited mode).
#
#   loadtest/metrics.sh <instance-id> <start> <end> [period-seconds]
#
# The times are UTC, as the campaign log writes them (2026-12-30T10:15:00Z). The period is 60
# by default, which needs detailed monitoring (`aws ec2 monitor-instances`); the credit metrics
# are reported every 5 minutes either way. Uses AWS_PROFILE and the region eu-north-1.
set -eu

if [ $# -lt 3 ]; then
  echo "usage: loadtest/metrics.sh <instance-id> <start> <end> [period-seconds]" >&2
  exit 2
fi
INSTANCE="$1"
START="$2"
END="$3"
PERIOD="${4:-60}"

metric() {
  name="$1"
  statistics="$2"
  echo "== $name ($statistics, every ${PERIOD}s)"
  # One column per statistic, after the timestamp.
  columns=""
  for statistic in $statistics; do columns="$columns,$statistic"; done
  aws cloudwatch get-metric-statistics --region eu-north-1 \
    --namespace AWS/EC2 --metric-name "$name" \
    --dimensions "Name=InstanceId,Value=$INSTANCE" \
    --start-time "$START" --end-time "$END" --period "$PERIOD" \
    --statistics $statistics \
    --query "sort_by(Datapoints,&Timestamp)[].[Timestamp$columns]" --output text
}

metric CPUUtilization "Average Maximum"
metric CPUCreditBalance "Average"
metric CPUCreditUsage "Sum"
metric CPUSurplusCreditBalance "Average"
metric CPUSurplusCreditsCharged "Sum"
metric NetworkIn "Sum"
metric NetworkOut "Sum"

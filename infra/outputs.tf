output "account_id" {
  description = "AWS account where the infrastructure is created."
  value       = data.aws_caller_identity.current.account_id
}

output "region" {
  description = "Region of the infrastructure."
  value       = var.aws_region
}

output "vpc_id" {
  description = "Identifier of the network."
  value       = module.network.vpc_id
}

output "public_subnet_id" {
  description = "Subnet of the compute instance."
  value       = module.network.public_subnet_id
}

output "private_subnet_id" {
  description = "Subnet without a route to the Internet."
  value       = module.network.private_subnet_id
}

output "compute_security_group_id" {
  description = "Security group of the compute instance."
  value       = module.network.compute_security_group_id
}

output "availability_zone" {
  description = "Zone of the subnets."
  value       = module.network.availability_zone
}

output "data_volume_id" {
  description = "Disk with the data of PostgreSQL."
  value       = module.storage.volume_id
}

output "instance_id" {
  description = "Instance that runs the containers. A Systems Manager session is opened with it."
  value       = module.compute.instance_id
}

output "public_ip" {
  description = "Public address of the instance."
  value       = module.compute.public_ip
}

output "health_urls" {
  description = "Where to check that the gateway and each service respond, through the gateway."
  value = [
    for path in ["health", "health/document-service", "health/traceability-service", "health/submission-service"] :
    "http://${module.compute.public_ip}/${path}"
  ]
}

output "api_url" {
  description = "Base address of the API: the gateway, on port 80."
  value       = "http://${module.compute.public_ip}"
}

output "github_actions_role_arn" {
  description = "Role that the CD workflow assumes. It goes in the AWS_ROLE_ARN secret of the repository."
  value       = module.cicd.role_arn
}

output "log_group_name" {
  description = "CloudWatch log group that holds the logs of the containers."
  value       = module.compute.log_group_name
}
